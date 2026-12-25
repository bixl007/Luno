import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server'
import { labEnabled } from '@/lib/lab/config'

const isProtectedRoute = createRouteMatcher(['/dashboard(.*)', '/forum(.*)'])

const site = clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) await auth.protect()
})

/** The Crash Lab has no sign-in, and nothing of the site: its visitors can end the server. */
function lab(req: NextRequest) {
  const { pathname } = req.nextUrl
  if (pathname === '/') {
    const page = new URL('/lab', req.url)
    page.host = req.headers.get('host') ?? page.host // behind a proxy req.url has this server's own address
    return NextResponse.redirect(page)
  }
  if (pathname === '/lab' || pathname.startsWith('/api/lab/')) return NextResponse.next()
  return new NextResponse('Not found', { status: 404 })
}

export default function middleware(req: NextRequest, event: NextFetchEvent) {
  return labEnabled() ? lab(req) : site(req, event)
}

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
}
