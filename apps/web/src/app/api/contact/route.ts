import { NextResponse, type NextRequest } from 'next/server';

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_IP = 5;
const ipHits = new Map<string, { count: number; resetAt: number }>();

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const now = Date.now();
  const bucket = ipHits.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    ipHits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    bucket.count += 1;
    if (bucket.count > MAX_REQUESTS_PER_IP) {
      return NextResponse.json(
        { message: 'Too many contact requests. Please wait a minute.' },
        { status: 429 },
      );
    }
  }

  const body = (await req.json()) as {
    name?: string;
    email?: string;
    message?: string;
    website?: string; // honeypot
    startedAt?: number;
  };

  // Spam protection: honeypot filled or submitted faster than 1.5s
  if (body.website && body.website.trim().length > 0) {
    return NextResponse.json({ ok: true });
  }
  if (typeof body.startedAt === 'number' && now - body.startedAt < 1500) {
    return NextResponse.json({ message: 'Submission too fast; please try again.' }, { status: 400 });
  }

  if (!body.name?.trim() || !body.email?.trim() || !body.message?.trim()) {
    return NextResponse.json({ message: 'Name, email, and message are required.' }, { status: 400 });
  }

  return NextResponse.json({ ok: true, receivedAt: new Date().toISOString() });
}
