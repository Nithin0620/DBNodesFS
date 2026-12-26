import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserRole } from "@dbnodesfs/shared";

export interface TokenPayload {
  userId: string;
  email: string;
  role: UserRole;
  workspaceId: string;
  exp: number;
}

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function signToken(data: Omit<TokenPayload, "exp">): string {
  const payload: TokenPayload = { ...data, exp: Date.now() + TOKEN_TTL_MS };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", AUTH_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts as [string, string];
  const expected = createHmac("sha256", AUTH_SECRET).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as TokenPayload;
    if (!payload.userId || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function isAdminEmail(email: string): boolean {
  const raw = process.env.ADMIN_EMAIL ?? "";
  const admins = raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.toLowerCase());
}

export async function verifyGoogleIdToken(credential: string): Promise<GoogleProfile | null> {
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
  );
  if (!res.ok) return null;

  const data = (await res.json()) as {
    sub?: string;
    email?: string;
    email_verified?: string;
    name?: string;
    picture?: string;
    aud?: string;
  };

  if (!data.sub || !data.email || data.email_verified !== "true") {
    return null;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (clientId && data.aud !== clientId) {
    return null;
  }

  return {
    sub: data.sub,
    email: data.email,
    name: data.name || data.email,
    picture: data.picture || "",
  };
}
