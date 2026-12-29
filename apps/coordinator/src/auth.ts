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

const AUTH_SECRET =
  process.env.AUTH_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "dev-secret-change-me");
if (!AUTH_SECRET) {
  throw new Error("AUTH_SECRET is required in production");
}
const TOKEN_TTL_SEC = 7 * 24 * 60 * 60;
const JWT_HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

export function signToken(data: Omit<TokenPayload, "exp">): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenPayload = { ...data, exp: now + TOKEN_TTL_SEC };
  const encoded = Buffer.from(JSON.stringify({ ...payload, iat: now })).toString("base64url");
  const signingInput = `${JWT_HEADER}.${encoded}`;
  const sig = createHmac("sha256", AUTH_SECRET).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, encoded, sig] = parts as [string, string, string];
  if (header !== JWT_HEADER) return null;
  const expected = createHmac("sha256", AUTH_SECRET).update(`${header}.${encoded}`).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as TokenPayload;
    if (!payload.userId || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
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
