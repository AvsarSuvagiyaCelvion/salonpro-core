import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { query } from '@/lib/db';
import { requireTenant, requireRole, invalidateUserAuthCache } from '@/lib/api-auth';
import { serverError } from '@/lib/http';

/**
 * Staff Panel Login Accounts API (Owner-only)
 * Manages rows in `users` with `role = 'staff'` scoped strictly to the owner's `salon_id`.
 */
export async function GET(request: Request) {
  try {
    const auth = await requireTenant(request);
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    if (auth.session.salonSlug === 'dixa-beauty-salon') {
      return NextResponse.json({
        accounts: [
          {
            id: 'demo-staff-user-1',
            full_name: 'Priya Patel (Front Desk)',
            email: 'staff@dixabeautysalon.in',
            role: 'staff',
            is_active: true,
            created_at: new Date().toISOString(),
          },
        ],
      });
    }

    const res = await query(
      `SELECT id, full_name, email, role, is_active, created_at
       FROM users
       WHERE salon_id = $1 AND role = 'staff'
       ORDER BY created_at DESC`,
      [auth.session.salonId]
    );

    return NextResponse.json({ accounts: res.rows });
  } catch (error) {
    return serverError(error, 'src/app/api/staff/accounts/route.ts:GET');
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireTenant(request);
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    if (auth.session.salonSlug === 'dixa-beauty-salon') {
      const body = await request.json().catch(() => ({}));
      return NextResponse.json(
        {
          account: {
            id: `demo-staff-user-${Date.now()}`,
            full_name: body.full_name || 'Demo Staff',
            email: body.email || 'staff.demo@dixabeautysalon.in',
            role: 'staff',
            is_active: true,
            created_at: new Date().toISOString(),
          },
          message: 'Staff login account created (Demo Mode)',
        },
        { status: 201 }
      );
    }

    const body = await request.json();
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cleanName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
    const cleanPassword = typeof body.password === 'string' ? body.password.trim() : '';

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json({ error: 'A valid email address is required.' }, { status: 400 });
    }
    if (!cleanName) {
      return NextResponse.json({ error: 'Full name is required.' }, { status: 400 });
    }
    if (!cleanPassword || cleanPassword.length < 8) {
      return NextResponse.json(
        { error: 'Password must be at least 8 characters long.' },
        { status: 400 }
      );
    }

    const existing = await query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [cleanEmail]);
    if (existing.rows.length > 0) {
      return NextResponse.json(
        { error: 'An account with this email already exists.' },
        { status: 409 }
      );
    }

    const passwordHash = await bcrypt.hash(cleanPassword, 12);
    const created = await query(
      `INSERT INTO users (salon_id, email, password_hash, role, full_name, is_active, created_at)
       VALUES ($1, $2, $3, 'staff', $4, true, NOW())
       RETURNING id, full_name, email, role, is_active, created_at`,
      [auth.session.salonId, cleanEmail, passwordHash, cleanName]
    );

    return NextResponse.json(
      {
        account: created.rows[0],
        message: 'Staff login account created successfully.',
      },
      { status: 201 }
    );
  } catch (error) {
    return serverError(error, 'src/app/api/staff/accounts/route.ts:POST');
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireTenant(request);
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    const body = await request.json();
    const { id, is_active, new_password } = body;

    if (!id) {
      return NextResponse.json({ error: 'Staff account ID is required.' }, { status: 400 });
    }

    if (new_password !== undefined) {
      const cleanPass = String(new_password).trim();
      if (cleanPass.length < 8) {
        return NextResponse.json(
          { error: 'New password must be at least 8 characters long.' },
          { status: 400 }
        );
      }
      const passwordHash = await bcrypt.hash(cleanPass, 12);
      const res = await query(
        `UPDATE users
         SET password_hash = $1
         WHERE id = $2 AND salon_id = $3 AND role = 'staff'
         RETURNING id, full_name, email, role, is_active`,
        [passwordHash, id, auth.session.salonId]
      );
      if (res.rows.length === 0) {
        return NextResponse.json({ error: 'Staff account not found in this salon.' }, { status: 404 });
      }
      invalidateUserAuthCache(res.rows[0].email);
      return NextResponse.json({ account: res.rows[0], message: 'Staff password updated successfully.' });
    }

    if (is_active !== undefined) {
      const res = await query(
        `UPDATE users
         SET is_active = $1
         WHERE id = $2 AND salon_id = $3 AND role = 'staff'
         RETURNING id, full_name, email, role, is_active`,
        [Boolean(is_active), id, auth.session.salonId]
      );
      if (res.rows.length === 0) {
        return NextResponse.json({ error: 'Staff account not found in this salon.' }, { status: 404 });
      }
      invalidateUserAuthCache(res.rows[0].email);
      return NextResponse.json({
        account: res.rows[0],
        message: `Staff account ${res.rows[0].is_active ? 'activated' : 'deactivated'}.`,
      });
    }

    return NextResponse.json({ error: 'No valid update fields provided.' }, { status: 400 });
  } catch (error) {
    return serverError(error, 'src/app/api/staff/accounts/route.ts:PATCH');
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireTenant(request);
    if (auth.error) return auth.error;

    const roleErr = requireRole(auth.session, ['owner']);
    if (roleErr) return roleErr;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'Staff account ID is required.' }, { status: 400 });
    }

    const res = await query(
      `DELETE FROM users
       WHERE id = $1 AND salon_id = $2 AND role = 'staff'
       RETURNING id, email`,
      [id, auth.session.salonId]
    );
    if (res.rows.length === 0) {
      return NextResponse.json({ error: 'Staff account not found in this salon.' }, { status: 404 });
    }

    invalidateUserAuthCache(res.rows[0].email);
    return NextResponse.json({ success: true, message: 'Staff login account deleted.' });
  } catch (error) {
    return serverError(error, 'src/app/api/staff/accounts/route.ts:DELETE');
  }
}
