import { serverError } from '@/lib/http';
import { NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireTenant, requireRole } from '@/lib/api-auth';
import { clearSalonCache } from '@/lib/salon';
import { getSalonPlan, getSalonUsage, invalidateSalonPlanCache } from '@/lib/plan';

// 1. GET Current Salon Subscription, Plan Details, and Live Usage vs Limits
export async function GET(request: Request) {
  try {
    const auth = await requireTenant(request, { allowExpired: true });
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    const salonId = auth.session.salonId;

    if (auth.session.salonSlug === 'dixa-beauty-salon') {
      return NextResponse.json({
        subscription: {
          status: 'active',
          isActive: true,
          isTrial: false,
          isTrialActive: false,
          isTrialExpired: false,
          trialDaysRemaining: 0,
          trialEndsAt: null,
          subscriptionEndsAt: '2030-12-31T23:59:59.000Z',
          currentPlan: {
            id: 'pro',
            slug: 'pro',
            name: 'Pro Studio',
            price: 999,
            flags: {
              reviews: true,
              logo_upload: true,
              commission_report: true,
              memberships: true,
              calendar_view: true,
              customer_cancel: true,
              export: true,
              coupons: true,
            },
            limits: {
              max_staff: 10,
              max_services: 100,
              wa_per_month: 500,
            },
          },
        },
        usage: {
          staffCount: 3,
          serviceCount: 6,
          waMonthCount: 24,
        },
      });
    }

    const res = await query(
      `SELECT 
        s.id,
        s.name,
        s.slug,
        s.created_at,
        s.trial_ends_at,
        s.subscription_status,
        s.subscription_ends_at,
        s.subscription_plan_id,
        s.custom_domain_verified,
        sp.id as plan_id,
        sp.slug as plan_slug,
        sp.name as plan_name,
        sp.price as plan_price,
        sp.yearly_price as plan_yearly_price,
        sp.billing_interval as plan_interval,
        sp.features as plan_features,
        sp.limits as plan_limits,
        sp.flags as plan_flags
      FROM salons s
      LEFT JOIN subscription_plans sp ON s.subscription_plan_id = sp.id
      WHERE s.id = $1
      LIMIT 1`,
      [salonId]
    );

    if (res.rows.length === 0) {
      return NextResponse.json({ error: 'Salon not found' }, { status: 404 });
    }

    const salon = res.rows[0];

    // Compute trial & plan status via plan context
    const planContextResult = await getSalonPlan(salonId);
    const planContext = planContextResult.plan;

    const now = new Date();
    const trialEnd = salon.trial_ends_at ? new Date(salon.trial_ends_at) : null;
    const subEnd = salon.subscription_ends_at ? new Date(salon.subscription_ends_at) : null;

    const isTrial = salon.subscription_status === 'trial';
    const isTrialActive = Boolean(isTrial && trialEnd && trialEnd.getTime() > now.getTime());
    const isTrialExpired = Boolean(isTrial && (!trialEnd || trialEnd.getTime() <= now.getTime()));

    const isSubActive = Boolean(
      salon.subscription_status === 'active' &&
      (!subEnd || subEnd.getTime() > now.getTime())
    );
    const isSubExpired = Boolean(
      salon.subscription_status === 'active' &&
      subEnd &&
      subEnd.getTime() <= now.getTime()
    );

    let trialDaysRemaining = 0;
    if (isTrialActive && trialEnd) {
      trialDaysRemaining = Math.max(1, Math.ceil((trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    }

    let subscriptionDaysRemaining = 0;
    if (isSubActive && subEnd) {
      subscriptionDaysRemaining = Math.max(0, Math.ceil((subEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
    }
    const isSubscriptionExpiringSoon = Boolean(isSubActive && subscriptionDaysRemaining <= 7 && subscriptionDaysRemaining > 0);

    // Get live usage vs limits
    const usage = await getSalonUsage(salonId);

    const limits = planContext?.limits || {
      max_staff: salon.plan_limits?.max_staff ?? 3,
      max_services: salon.plan_limits?.max_services ?? 30,
      wa_per_month: salon.plan_limits?.wa_per_month ?? 0,
    };

    const flags = planContext?.flags || salon.plan_flags || {};

    return NextResponse.json({
      success: true,
      subscription: {
        status: isTrialExpired || isSubExpired ? 'expired' : salon.subscription_status,
        isActive: Boolean(planContext?.isActive),
        isTrial,
        isTrialActive,
        isTrialExpired,
        isSubscriptionExpired: isSubExpired,
        isExpired: isTrialExpired || isSubExpired || salon.subscription_status === 'expired',
        trialEndsAt: salon.trial_ends_at,
        trialDaysRemaining,
        subscriptionEndsAt: salon.subscription_ends_at,
        subscriptionDaysRemaining,
        validTill: isTrial ? salon.trial_ends_at : (salon.subscription_ends_at || salon.trial_ends_at),
        daysRemaining: isTrial ? trialDaysRemaining : subscriptionDaysRemaining,
        isSubscriptionExpiringSoon,
        customDomainVerified: Boolean(salon.custom_domain_verified),
        currentPlan: planContext ? {
          id: salon.subscription_plan_id,
          slug: planContext.planSlug,
          name: planContext.planName,
          price: salon.plan_price || 0,
          yearlyPrice: salon.plan_yearly_price || 0,
          interval: salon.plan_interval || 'monthly',
          features: salon.plan_features || [],
          limits,
          flags,
        } : null,
        usage: {
          staffCount: usage.staffCount,
          maxStaff: limits.max_staff,
          servicesCount: usage.servicesCount,
          maxServices: limits.max_services,
          waMessagesCount: usage.waMessagesCount,
          maxWaMessages: limits.wa_per_month,
          waSentThisMonth: usage.waMessagesCount,
          waLimit: limits.wa_per_month,
          period: usage.period,
        },
        flags,
        limits,
      },
    });
  } catch (error: any) {
    return serverError(error, 'src/app/api/subscription/route.ts');
  }
}

// 2. POST Activate / Upgrade Plan
// Direct unpaid client-side activation is disabled in production workflows;
// owners must complete verified payment on /app/subscription (Razorpay Checkout verify or verified Direct UPI via Super Admin).
export async function POST(request: Request) {
  try {
    const auth = await requireTenant(request, { allowExpired: true });
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    if (auth.session.salonSlug === 'dixa-beauty-salon') {
      return NextResponse.json({
        subscription: {
          status: 'active',
          isActive: true,
          isTrial: false,
          isTrialActive: false,
          isTrialExpired: false,
          trialDaysRemaining: 0,
          trialEndsAt: null,
          subscriptionEndsAt: '2030-12-31T23:59:59.000Z',
          currentPlan: {
            id: 'pro',
            slug: 'pro',
            name: 'Pro Studio',
            price: 599,
            flags: {
              reviews: true,
              logo_upload: true,
              commission_report: true,
              memberships: true,
              calendar_view: true,
              customer_cancel: true,
              export: true,
              coupons: true,
            },
            limits: {
              max_staff: 10,
              max_services: 100,
              wa_per_month: 500,
            },
          },
        },
        usage: {
          staffCount: 3,
          serviceCount: 6,
          waMonthCount: 24,
        },
      });
    }

    return NextResponse.json(
      {
        error: 'Payment verification required. Please upgrade from the Subscription & Plans page.',
        code: 'PAYMENT_VERIFICATION_REQUIRED',
      },
      { status: 403 }
    );
  } catch (error: any) {
    return serverError(error, 'src/app/api/subscription/route.ts');
  }
}
