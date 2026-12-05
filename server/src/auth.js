import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { ApiError, config } from './config.js';
import { db, id } from './db.js';
import { packageCode } from './documents.js';

const COOKIE = 'docgenie_session';
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.secureCookie, path: '/' };
export const email = z.string().trim().toLowerCase().email().max(120);
const password = z.string().min(12).max(72).refine((value) => Buffer.byteLength(value) <= 72);
const invalid = () => new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
const loginSchema = z.object({ email, password: z.string().min(1).max(100) });
const dummyHash = bcrypt.hashSync('invalid-credential-placeholder', 10);

export const userView = ({ _id, email, name, role, packageIds, active }) =>
  ({ id: _id, email, name, role, packageIds, active });

export async function login(req, res) {
  const input = loginSchema.parse(req.body);
  const user = await db.users.findOne({ email: input.email });
  const matches = await bcrypt.compare(input.password, user?.passwordHash || dummyHash);
  if (!user?.active || !matches) throw new ApiError(401, 'BAD_CREDENTIALS', 'Email or password is incorrect.');
  const token = jwt.sign({}, config.jwt, {
    subject: user._id, expiresIn: '8h', algorithm: 'HS256', issuer: 'docgenie', audience: 'docgenie-local',
  });
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: 8 * 3600 * 1000 }).json(userView(user));
}

export function logout(_req, res) {
  res.clearCookie(COOKIE, cookieOptions).status(204).end();
}

export async function authenticate(req, _res, next) {
  let claims;
  try {
    claims = jwt.verify(req.cookies[COOKIE], config.jwt, {
      algorithms: ['HS256'], issuer: 'docgenie', audience: 'docgenie-local',
    });
  } catch {
    throw invalid();
  }
  const user = await db.users.findOne({ _id: claims.sub, active: true });
  if (!user) throw invalid();
  req.user = user;
  next();
}

export function admin(req, _res, next) {
  if (req.user.role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Administrator access is required.');
  next();
}

export const userSchema = z.object({
  email, name: z.string().trim().min(2).max(100), password,
  role: z.enum(['admin', 'engineer', 'head']),
  packageIds: z.array(packageCode).max(30).default([]).transform((values) => [...new Set(values)]),
  active: z.boolean().default(true),
});
export const userUpdate = userSchema.omit({ email: true }).partial().strict();

export async function validatePackages(packageIds) {
  if (await db.packages.countDocuments({ code: { $in: packageIds } }) !== packageIds.length) {
    throw new ApiError(422, 'UNKNOWN_PACKAGE', 'Choose existing packages for this user.');
  }
}

const demoUsers = [
  ['admin', 'Demo Administrator', 'admin', []],
  ['engineer.a', 'Anika · Package A', 'engineer', ['PKG-A']],
  ['engineer.b', 'Dev · Package B', 'engineer', ['PKG-B']],
  ['head', 'Head Office', 'head', []],
];

export async function seedUsers() {
  if (!config.demo) {
    if (await db.users.countDocuments({ role: 'admin' })) return;
    const parsed = userSchema.parse({
      email: process.env.ADMIN_EMAIL, name: 'Administrator',
      password: process.env.ADMIN_PASSWORD, role: 'admin',
    });
    await db.users.insertOne({ _id: id(),
      email: parsed.email, name: parsed.name, role: parsed.role, packageIds: parsed.packageIds,
      active: true, passwordHash: await bcrypt.hash(parsed.password, 10) });
    return;
  }
  for (const [code, name] of [['PKG-A', 'Package A · North Corridor'], ['PKG-B', 'Package B · River Corridor']]) {
    await db.packages.updateOne({ code }, { $setOnInsert: { _id: id(), code, name } }, { upsert: true });
  }
  const passwordHash = await bcrypt.hash('MeridianDemo!26', 10);
  for (const [account, name, role, packageIds] of demoUsers) {
    const address = `${account}@docgenie.local`;
    await db.users.updateOne({ email: address }, {
      $setOnInsert: { _id: id(), email: address, name, role, packageIds, active: true, passwordHash },
    }, { upsert: true });
  }
}
