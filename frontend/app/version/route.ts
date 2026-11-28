// The build ID of whichever deployment serves this request. Built statically,
// so it's the newest deployment's ID once that one is live.
export const dynamic = 'force-static';

export function GET() {
  return Response.json(
    { build: process.env.NEXT_PUBLIC_BUILD_ID || 'dev' },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
