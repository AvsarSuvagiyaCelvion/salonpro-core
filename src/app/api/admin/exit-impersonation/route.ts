import { serverError, isSecureRequest } from '@/lib/http';
import { NextResponse } from 'next/server';
import { COOKIE_NAME } from '@/lib/auth';

export async function POST(request: Request) {
  try {
    const isSecure = isSecureRequest(request);
    const response = NextResponse.json({
      success: true,
      redirectUrl: '/admin/salons',
      message: 'Exited impersonation mode successfully.',
    });

    // Clear tenant session cookie
    response.cookies.set(COOKIE_NAME, '', {
      httpOnly: true,
      secure: isSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });

    // Clear impersonation indicator cookie
    response.cookies.set('studiodesk_impersonation', '', {
      httpOnly: false,
      secure: isSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });

    return response;
  } catch (error: any) {
    return serverError(error, 'src/app/api/admin/exit-impersonation/route.ts');
  }
}

