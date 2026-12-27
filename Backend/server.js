// AddaApp backend — single-file build of the Express 5 + Mongoose 9 API.
// API contract: ../docs/backend/API.md   Deployment: ../docs/backend/README.md
// Commands: node server.js [db:init | create-super-admin --email E --name N | check-secrets | dev:db]

import fs$1 from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import 'dotenv/config';
import { z, ZodError } from 'zod';
import pino from 'pino';
import express, { Router } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import { pinoHttp } from 'pino-http';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import fs from 'node:fs/promises';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

const bool = (def) => z.string().optional().transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes'].includes(v.toLowerCase())));
const list = z.string().optional().transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3015),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  MONGODB_DB_NAME: z.string().default('addaapp'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  OTP_HASH_SECRET: z.string().min(16).optional(),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_DAYS_MOBILE: z.coerce.number().default(30),
  REFRESH_TOKEN_DAYS_PANEL: z.coerce.number().default(7),
  PUBLIC_API_BASE_URL: z.string().default('http://localhost:3015'),
  PANEL_BASE_URL: z.string().default('http://localhost:5173'),
  TRUST_PROXY: z.string().optional(),
  // 32-byte key (64 hex chars or base64) that encrypts vendor PAN / Aadhaar / bank account numbers at rest.
  KYC_ENCRYPTION_KEY: z.string().optional(),
  LOG_LEVEL: z.string().optional(),

  OTP_PROVIDER: z.enum(['none', 'test', 'msg91', 'twilio']).default('none'),
  OTP_TEST_MODE: bool(false),
  OTP_TEST_CODE: z.string().regex(/^\d{6}$/).default('246810'),
  OTP_PROVIDER_API_KEY: z.string().optional(),
  MSG91_TEMPLATE_ID: z.string().optional(),
  MSG91_SENDER_ID: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  OTP_TTL_SECONDS: z.coerce.number().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().default(60),

  PAYMENT_PROVIDER: z.enum(['none', 'razorpay', 'cashfree']).default('none'),
  // Cashfree PG + Easy Split (skills/cashfree-payments). CASHFREE_ENV=sandbox labels every payment "Test mode".
  CASHFREE_APP_ID: z.string().optional(),
  CASHFREE_SECRET_KEY: z.string().optional(),
  CASHFREE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  // Tests only: a local fake gateway. Ignored in production.
  CASHFREE_API_BASE: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  PAYMENT_SECRET_KEY: z.string().optional(),
  PAYMENT_WEBHOOK_SECRET: z.string().optional(),

  STORAGE_PROVIDER: z.enum(['local']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('uploads'),
  STORAGE_SECRET: z.string().optional(),
  MAX_UPLOAD_MB: z.coerce.number().default(8),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  // Resend HTTP API (preferred when set; SMTP above is the fallback). From address must use a domain verified in Resend.
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  // Tests only: a fake Resend API base URL. Ignored in production.
  RESEND_API_BASE: z.string().optional(),
  // App sign-in second step: email a 6-digit code after the password (skills/email-otp-auth).
  // Not set → ON whenever email is set up (Resend or SMTP). LOGIN_EMAIL_OTP=false turns it off.
  LOGIN_EMAIL_OTP: z.string().optional(),
  // Local tests only: keep sent mail in memory (GET /api/v1/dev/outbox). Forbidden in production.
  MAIL_TEST_OUTBOX: bool(false),

  EXPO_ACCESS_TOKEN: z.string().optional(),
  PUSH_NOTIFICATION_CONFIG: z.string().optional(),
  JOBS_ENABLED: bool(true),
  // Interim resident sign-in with phone + password while no SMS provider is configured.
  // Phone numbers are NOT verified in this mode; society admins' membership approval is the identity check.
  RESIDENT_PASSWORD_LOGIN: bool(false),
  // Sign-in attempts allowed per IP per 15 minutes (accounts also lock after 5 wrong passwords).
  LOGIN_RATE_LIMIT: z.coerce.number().int().min(5).max(10000).default(20),
  // Public form submissions (society applications, document uploads) allowed per IP per hour.
  PUBLIC_FORM_RATE_LIMIT: z.coerce.number().int().min(5).max(10000).default(60),
});

const raw = { ...process.env };
// Accept the legacy variable name supplied with the original project brief.
if (!raw.MONGODB_URI && raw.Mongo_URI) raw.MONGODB_URI = raw.Mongo_URI;
// OTP_SECRET is accepted as another name for OTP_HASH_SECRET.
if (!raw.OTP_HASH_SECRET && raw.OTP_SECRET) raw.OTP_HASH_SECRET = raw.OTP_SECRET;

const parsed = schema.safeParse(raw);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // Never print values: only the variable names that failed validation.
  console.error(`Invalid backend environment configuration:\n${issues}`);
  process.exit(1);
}

const env = parsed.data;
env.isProd = env.NODE_ENV === 'production';
env.isTest = env.NODE_ENV === 'test';
env.otpHashSecret = env.OTP_HASH_SECRET || env.JWT_REFRESH_SECRET;

if (env.isProd && env.MAIL_TEST_OUTBOX) {
  console.error('MAIL_TEST_OUTBOX is forbidden in production.');
  process.exit(1);
}
env.mailFrom = env.RESEND_API_KEY ? env.RESEND_FROM_EMAIL || env.MAIL_FROM : env.MAIL_FROM;
env.mailProvider = env.RESEND_API_KEY && env.mailFrom ? 'resend' : env.SMTP_HOST && env.MAIL_FROM ? 'smtp' : null;
{
  const v = String(env.LOGIN_EMAIL_OTP ?? '').trim().toLowerCase();
  env.loginEmailOtp = v === '' ? !!(env.mailProvider || (env.MAIL_TEST_OUTBOX && !env.isProd)) : ['1', 'true', 'yes'].includes(v);
}
if (env.isProd && !env.mailProvider) console.warn('Email is not set up (RESEND_API_KEY + RESEND_FROM_EMAIL): app sign-in runs without the emailed code and forgot password is unavailable.');
if (env.isProd && env.loginEmailOtp && !env.mailProvider) {
  console.error('LOGIN_EMAIL_OTP=true needs email: RESEND_API_KEY + RESEND_FROM_EMAIL (or SMTP_HOST + MAIL_FROM). Without email nobody could sign in.');
  process.exit(1);
}
if (env.isProd && env.OTP_PROVIDER === 'test') {
  console.error('OTP_PROVIDER=test is forbidden in production.');
  process.exit(1);
}

env.kycKey = null;
if (env.KYC_ENCRYPTION_KEY) {
  const raw = env.KYC_ENCRYPTION_KEY.trim();
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    console.error('KYC_ENCRYPTION_KEY must be 32 bytes: 64 hex characters or base64 of 32 bytes.');
    process.exit(1);
  }
  env.kycKey = key;
}

env.paymentsConfigured =
  env.PAYMENT_PROVIDER === 'cashfree' ? !!env.CASHFREE_APP_ID && !!env.CASHFREE_SECRET_KEY : env.PAYMENT_PROVIDER === 'razorpay' && !!env.RAZORPAY_KEY_ID && !!env.PAYMENT_SECRET_KEY;
env.paymentMode = env.PAYMENT_PROVIDER === 'cashfree' ? env.CASHFREE_ENV : env.PAYMENT_PROVIDER === 'razorpay' ? 'production' : null;
env.otpTestEnabled = !env.isProd && env.OTP_PROVIDER === 'test' && env.OTP_TEST_MODE;

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-razorpay-signature"]',
  'req.headers["x-webhook-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.otp',
  '*.code',
  '*.refreshToken',
  '*.accessToken',
  '*.token',
  '*.accessKey',
  '*.secret',
  '*.MONGODB_URI',
];

const logger = pino({
  level: env.LOG_LEVEL || (env.isTest ? 'silent' : env.isProd ? 'info' : 'debug'),
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  base: { service: 'addaapp-backend' },
});

/** Strip credentials from a connection string before it is ever logged. */
const maskUri = (uri = '') => uri.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@');

mongoose.set('strictQuery', true);

async function connectDatabase(uri = env.MONGODB_URI, dbName = env.MONGODB_DB_NAME) {
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
  mongoose.connection.on('error', (err) => logger.error({ err: { message: err.message } }, 'MongoDB connection error'));
  try {
    await mongoose.connect(uri, {
      dbName,
      autoIndex: !env.isProd,
      serverSelectionTimeoutMS: 15000,
      maxPoolSize: 20,
    });
    logger.info({ host: maskUri(uri).split('@').pop()?.split('/')[0], dbName }, 'MongoDB connected');
    return mongoose.connection;
  } catch (err) {
    // Report the reason without leaking credentials.
    logger.fatal({ reason: err.message?.replace(uri, maskUri(uri)) }, 'MongoDB connection failed — check MONGODB_URI, network access and Atlas IP allowlist');
    throw err;
  }
}

const isDatabaseReady = () => mongoose.connection.readyState === 1;

async function disconnectDatabase() {
  await mongoose.disconnect();
}

const { Schema: Schema$6, model: model$6 } = mongoose;
const ObjectId$6 = Schema$6.Types.ObjectId;

const userSchema = new Schema$6(
  {
    name: { type: String, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, match: /^[6-9]\d{9}$/ },
    phoneVerifiedAt: Date,
    email: { type: String, trim: true, lowercase: true, maxlength: 200 },
    passwordHash: { type: String, select: false },
    emailVerifiedAt: Date,
    // Delivery partners only (accountType 'delivery'): the vendor they deliver for and their fee per delivery.
    delivery: {
      vendor: { type: ObjectId$6, ref: 'User' },
      feePaise: { type: Number, min: 0, max: 10_000_00 },
      addedAt: Date,
    },
    // Platform role only. Society-level roles live in SocietyStaff / SocietyMembership.
    platformRole: { type: String, enum: ['user', 'super_admin', 'sub_admin'], default: 'user' },
    // sub_admin only: what this Master Admin helper may see / do (see PLATFORM_PERMISSIONS). The owner has everything.
    platformPermissions: { type: [String], default: undefined },
    // member: residents & customers (societies, bookings). vendor: lists properties/services, never joins a society.
    // delivery: a vendor's delivery partner (skills/delivery-partners) — only the delivery screens of the app.
    accountType: { type: String, enum: ['member', 'vendor', 'delivery'], default: 'member' },
    status: { type: String, enum: ['active', 'pending_setup', 'disabled'], default: 'active' },
    disabledReason: String,
    city: { type: String, trim: true, maxlength: 80 },
    avatar: { type: ObjectId$6, ref: 'UploadedMedia' },
    failedLoginCount: { type: Number, default: 0 },
    lockedUntil: Date,
    lastLoginAt: Date,
    passwordSetupTokenHash: { type: String, select: false },
    passwordSetupExpiresAt: { type: Date, select: false },
    passwordChangedAt: Date,
    settings: {
      pushEnabled: { type: Boolean, default: true },
    },
    // Member wallet (skills/member-wallet): integer paise, changed only with guarded updates + a WalletEntry each time.
    walletPaise: { type: Number, min: 0, default: 0 },
    // ₹50 joining bonus: credited once per account, when a society that has the bonus on approves the member.
    joiningBonus: { creditedAt: Date, society: { type: ObjectId$6, ref: 'Society' }, amountPaise: Number, seenAt: Date },
  },
  { timestamps: true },
);
userSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
userSchema.index({ platformRole: 1, status: 1 });
userSchema.index({ 'delivery.vendor': 1 }, { partialFilterExpression: { 'delivery.vendor': { $exists: true } } });
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.passwordHash;
    delete ret.passwordSetupTokenHash;
    delete ret.passwordSetupExpiresAt;
    delete ret.failedLoginCount;
    delete ret.lockedUntil;
    delete ret.__v;
    return ret;
  },
});
const User = model$6('User', userSchema);

const sessionSchema = new Schema$6(
  {
    user: { type: ObjectId$6, ref: 'User', required: true, index: true },
    // mobile = member/vendor app, panel = SocialPanel / Master Admin, gate = gateman in the app,
    // vendor = the retired Vendor Panel website (kept so old session documents stay valid).
    client: { type: String, enum: ['mobile', 'panel', 'vendor', 'gate'], required: true },
    refreshTokenHash: { type: String, required: true },
    previousTokenHash: String,
    deviceName: { type: String, maxlength: 120 },
    ip: String,
    userAgent: { type: String, maxlength: 300 },
    expiresAt: { type: Date, required: true },
    lastUsedAt: Date,
    revokedAt: Date,
    revokedReason: String,
  },
  { timestamps: true },
);
sessionSchema.index({ refreshTokenHash: 1 }, { unique: true });
sessionSchema.index({ previousTokenHash: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 });
const UserSession = model$6('UserSession', sessionSchema);

const otpSchema = new Schema$6(
  {
    phone: { type: String, required: true, index: true },
    codeHash: { type: String, required: true, select: false },
    provider: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    expiresAt: { type: Date, required: true },
    consumedAt: Date,
    ip: String,
    resendAvailableAt: Date,
  },
  { timestamps: true },
);
otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 });
otpSchema.index({ phone: 1, createdAt: -1 });
const OTPChallenge = model$6('OTPChallenge', otpSchema);

/**
 * Email codes (skills/email-otp-auth, skills/delivery-partners): login second step, forgot password, delivery hand-over.
 * Only an HMAC of the code is stored; a challenge is consumed once (guarded update).
 */
const emailOtpSchema = new Schema$6(
  {
    purpose: { type: String, enum: ['login', 'reset', 'delivery'], required: true },
    user: { type: ObjectId$6, ref: 'User' },
    email: { type: String, required: true, lowercase: true },
    ref: { type: ObjectId$6 }, // delivery: the ProductOrder
    codeHash: { type: String, required: true, select: false },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    expiresAt: { type: Date, required: true },
    resendAvailableAt: Date,
    consumedAt: Date,
    // login: how the session will be created once the code is right.
    meta: { client: String, deviceName: String, accountType: String },
    ip: String,
    // reset: after the code is verified, a one-time token (15 min) lets the app set the new password.
    resetTokenHash: { type: String, select: false },
    resetTokenExpiresAt: Date,
    resetTokenUsedAt: Date,
  },
  { timestamps: true },
);
emailOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 3600 });
emailOtpSchema.index({ resetTokenHash: 1 }, { sparse: true });
emailOtpSchema.index({ email: 1, purpose: 1, createdAt: -1 });
const EmailOtp = model$6('EmailOtp', emailOtpSchema);

/** App dashboard banners (skills/app-banners): images managed in Master Admin → Banners. */
const bannerSchema = new Schema$6(
  {
    audience: { type: String, enum: ['member', 'vendor'], required: true },
    image: { type: ObjectId$6, ref: 'UploadedMedia', required: true },
    title: { type: String, trim: true, maxlength: 120 },
    active: { type: Boolean, default: true },
    sort: { type: Number, default: 0 },
    createdBy: { type: ObjectId$6, ref: 'User' },
  },
  { timestamps: true },
);
bannerSchema.index({ audience: 1, active: 1, sort: 1 });
const Banner = model$6('Banner', bannerSchema);

/** Delivery partner withdrawal: the vendor pays outside NIVASA and marks it paid (skills/delivery-partners). */
const deliveryPayoutSchema = new Schema$6(
  {
    partner: { type: ObjectId$6, ref: 'User', required: true },
    vendor: { type: ObjectId$6, ref: 'User', required: true },
    amountPaise: { type: Number, required: true, min: 100, validate: { validator: Number.isInteger, message: 'Amount must be whole paise' } },
    status: { type: String, enum: ['requested', 'paid', 'rejected'], default: 'requested' },
    payTo: {
      method: { type: String, enum: ['bank', 'upi'], required: true },
      accountHolder: { type: String, maxlength: 120 },
      accountEnc: { type: String, select: false },
      accountLast4: String,
      ifsc: String,
      upiId: { type: String, maxlength: 100 },
    },
    note: { type: String, maxlength: 300 },
    reference: { type: String, maxlength: 100 },
    decisionNote: { type: String, maxlength: 300 },
    decidedBy: { type: ObjectId$6, ref: 'User' },
    decidedAt: Date,
  },
  { timestamps: true },
);
deliveryPayoutSchema.index({ vendor: 1, status: 1, createdAt: -1 });
deliveryPayoutSchema.index({ partner: 1, createdAt: -1 });
deliveryPayoutSchema.index({ partner: 1 }, { unique: true, partialFilterExpression: { status: 'requested' } });
const DeliveryPayout = model$6('DeliveryPayout', deliveryPayoutSchema);

/** ₹50 joining bonus for new members (skills/member-wallet). */
const JOINING_BONUS_PAISE = 5000;

/** Member wallet history (append-only). balanceAfterPaise = the wallet right after this entry. */
const walletEntrySchema = new Schema$6(
  {
    user: { type: ObjectId$6, ref: 'User', required: true },
    direction: { type: String, enum: ['credit', 'debit'], required: true },
    // joining_bonus: +₹50 on approval · used: spent on an order / booking · lapsed: the rest of the wallet ends when it
    // is used (the whole wallet is used at once) · refund: order / booking cancelled → everything taken comes back.
    reason: { type: String, enum: ['joining_bonus', 'used', 'lapsed', 'refund'], required: true },
    amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isInteger, message: 'Whole paise only' } },
    balanceAfterPaise: { type: Number, required: true, min: 0 },
    refKind: { type: String, enum: ['order', 'booking'] },
    ref: { type: ObjectId$6 },
    society: { type: ObjectId$6, ref: 'Society' },
    note: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);
walletEntrySchema.index({ user: 1, createdAt: -1 });
walletEntrySchema.index({ user: 1 }, { unique: true, partialFilterExpression: { reason: 'joining_bonus' } });
walletEntrySchema.index({ refKind: 1, ref: 1, reason: 1 }, { unique: true, partialFilterExpression: { reason: { $in: ['used', 'lapsed', 'refund'] } } });
const WalletEntry = model$6('WalletEntry', walletEntrySchema);

const pushTokenSchema = new Schema$6(
  {
    user: { type: ObjectId$6, ref: 'User', required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ['android', 'ios', 'web'], default: 'android' },
    session: { type: ObjectId$6, ref: 'UserSession' },
    lastSeenAt: Date,
  },
  { timestamps: true },
);
const PushToken = model$6('PushToken', pushTokenSchema);

const { Schema: Schema$5, model: model$5 } = mongoose;
const ObjectId$5 = Schema$5.Types.ObjectId;

/** GeoJSON point { type: 'Point', coordinates: [lng, lat] }; the whole object is absent when no location is set. */
const geoPointField = () => ({ type: { type: String, enum: ['Point'] }, coordinates: { type: [Number], default: undefined } });

/**
 * Property facts collected when a society is registered (public form or a Partner's "Add society") and copied to the
 * society on approval. Plot layouts have no buildings / floors; `totalUnits` = flats or plots.
 */
const propertyDetailsFields = {
  propertyType: { type: String, enum: ['building', 'plot'] },
  registrationStatus: { type: String, enum: ['registered', 'unregistered'] },
  totalBuildings: { type: Number, min: 1, max: 1000 },
  totalFloors: { type: Number, min: 1, max: 200 },
  chiefPromoter: { name: { type: String, trim: true, maxlength: 120 }, phone: String },
  builder: { name: { type: String, trim: true, maxlength: 160 }, phone: String },
};

const addressFields = {
  addressLine: { type: String, trim: true, maxlength: 300 },
  area: { type: String, trim: true, maxlength: 120 },
  city: { type: String, trim: true, maxlength: 80 },
  state: { type: String, trim: true, maxlength: 80 },
  pincode: { type: String, trim: true, match: /^\d{6}$/ },
};

const registrationSchema = new Schema$5(
  {
    referenceCode: { type: String, required: true, unique: true },
    accessKeyHash: { type: String, required: true, select: false },
    status: { type: String, enum: ['draft', 'submitted', 'under_review', 'approved', 'rejected'], default: 'submitted', index: true },
    societyName: { type: String, required: true, trim: true, maxlength: 160 },
    ...addressFields,
    phone: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    totalUnits: { type: Number, min: 0, max: 100000 },
    propertyDetails: propertyDetailsFields,
    // Sanctioned layout plan (upload purpose "registration"), kept apart from the other `documents`.
    layoutPlan: { type: ObjectId$5, ref: 'UploadedMedia' },
    // Society photos (1–4 images, upload purpose "registration"), required in "Add society"; copied to the Society.
    photos: [{ type: ObjectId$5, ref: 'UploadedMedia' }],
    // 'platform' = added by the owner or a Partner in Master Admin / the Partner app (Add society).
    source: { type: String, enum: ['public', 'platform'], default: 'public' },
    submittedBy: { type: ObjectId$5, ref: 'User', index: true },
    representative: {
      name: { type: String, required: true, trim: true, maxlength: 120 },
      designation: { type: String, trim: true, maxlength: 80 },
      phone: { type: String, required: true },
      email: { type: String, required: true, lowercase: true, trim: true },
    },
    documents: [{ type: ObjectId$5, ref: 'UploadedMedia' }],
    submittedAt: Date,
    reviewedBy: { type: ObjectId$5, ref: 'User' },
    reviewedAt: Date,
    decisionReason: { type: String, maxlength: 1000 },
    society: { type: ObjectId$5, ref: 'Society' },
    // Optional map location picked on the public form; copied to the society on approval.
    location: geoPointField(),
    locationLabel: { type: String, trim: true, maxlength: 200 },
  },
  { timestamps: true },
);
const SocietyRegistration = model$5('SocietyRegistration', registrationSchema);

const societySchema = new Schema$5(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    code: { type: String, required: true, unique: true },
    ...addressFields,
    phone: String,
    email: { type: String, lowercase: true, trim: true },
    description: { type: String, maxlength: 2000 },
    totalUnits: { type: Number, min: 0, max: 100000 },
    propertyDetails: propertyDetailsFields,
    layoutPlan: { type: ObjectId$5, ref: 'UploadedMedia' },
    photos: [{ type: ObjectId$5, ref: 'UploadedMedia' }],
    // Branding shown in SocialPanel (public image, upload purpose "society_logo") and the society's map location.
    logo: { type: ObjectId$5, ref: 'UploadedMedia' },
    location: geoPointField(),
    locationLabel: { type: String, trim: true, maxlength: 200 },
    status: { type: String, enum: ['active', 'suspended'], default: 'active', index: true },
    suspendedReason: String,
    registration: { type: ObjectId$5, ref: 'SocietyRegistration' },
    billing: {
      defaultAmountPaise: { type: Number, min: 0, default: 0 },
      dueDayOfMonth: { type: Number, min: 1, max: 28, default: 10 },
      lateFeePaise: { type: Number, min: 0, default: 0 },
      autoGenerate: { type: Boolean, default: false },
      generateOnDay: { type: Number, min: 1, max: 28, default: 1 },
      invoicePrefix: { type: String, default: 'INV', maxlength: 10 },
    },
    payments: {
      // Online collection stays disabled until the platform has verified a settlement route for this society.
      onlineEnabled: { type: Boolean, default: false },
      // cashfree_split: linkedAccountId = the society's Cashfree Easy Split vendor id (money goes to the society's bank);
      // platform_collect: collected in NIVASA's Cashfree account and settled to the society outside the app.
      settlementMode: { type: String, enum: ['none', 'razorpay_route', 'society_merchant', 'cashfree_split', 'platform_collect'], default: 'none' },
      linkedAccountId: { type: String, trim: true },
      verifiedAt: Date,
      verifiedBy: { type: ObjectId$5, ref: 'User' },
    },
    // Payout KYC (skills/society-payouts): what Cashfree needs to pay dues straight into the society's bank account.
    // Entered by the society admin (SocialPanel) or the Master Admin / a Partner; approval creates the Cashfree vendor.
    payoutKyc: {
      status: { type: String, enum: ['not_submitted', 'submitted', 'approved', 'rejected'], default: 'not_submitted' },
      legalName: { type: String, maxlength: 120 },
      accountType: { type: String, enum: ['individual', 'business'] },
      lineOfBusiness: String,
      gstin: String,
      address: { type: String, maxlength: 300 },
      city: { type: String, maxlength: 80 },
      pincode: String,
      contactName: { type: String, maxlength: 120 },
      contactEmail: { type: String, maxlength: 200 },
      contactPhone: String,
      panEnc: { type: String, select: false },
      panLast4: String,
      aadhaarEnc: { type: String, select: false },
      aadhaarLast4: String,
      bankAccountHolder: { type: String, maxlength: 120 },
      bankAccountEnc: { type: String, select: false },
      bankAccountLast4: String,
      bankIfsc: String,
      bankName: { type: String, maxlength: 120 },
      panPhoto: { type: ObjectId$5, ref: 'UploadedMedia' },
      aadhaarFront: { type: ObjectId$5, ref: 'UploadedMedia' },
      aadhaarBack: { type: ObjectId$5, ref: 'UploadedMedia' },
      submittedAt: Date,
      submittedBy: { type: ObjectId$5, ref: 'User' },
      reviewedAt: Date,
      reviewedBy: { type: ObjectId$5, ref: 'User' },
      note: { type: String, maxlength: 500 },
    },
    payout: {
      provider: String,
      cfVendorId: String,
      status: { type: String, enum: ['not_created', 'pending', 'active', 'failed', 'blocked'], default: 'not_created' },
      providerStatus: String,
      message: { type: String, maxlength: 300 },
      docs: [{ _id: false, docType: String, media: { type: ObjectId$5, ref: 'UploadedMedia' }, status: String, remarks: String, at: Date }],
      syncedHash: { type: String, select: false },
      updatedAt: Date,
    },
    openingBalancePaise: { type: Number, default: 0 },
    openingBalanceDate: Date,
    settings: {
      listingsRequireApproval: { type: Boolean, default: true },
      bookingsRequireApproval: { type: Boolean, default: false },
      // New members approved here get the ₹50 wallet joining bonus (Master Admin can turn it off per society).
      joiningBonus: { type: Boolean, default: true },
    },
  },
  { timestamps: true },
);
societySchema.index({ name: 'text', city: 'text', area: 'text' });
societySchema.index({ city: 1, status: 1 });
const Society = model$5('Society', societySchema);

const staffSchema = new Schema$5(
  {
    society: { type: ObjectId$5, ref: 'Society', required: true },
    user: { type: ObjectId$5, ref: 'User', required: true },
    // gateman = gate security: signs in only in the app (session client "gate"), never in SocialPanel.
    role: { type: String, enum: ['admin', 'treasurer', 'secretary', 'manager', 'committee', 'gateman'], required: true },
    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    title: { type: String, maxlength: 80 },
    // Gatemen only: contact number kept on the staff record (not on the account, so it never clashes with a member's phone).
    phone: { type: String, match: /^[6-9]\d{9}$/ },
    addedBy: { type: ObjectId$5, ref: 'User' },
  },
  { timestamps: true },
);
staffSchema.index({ society: 1, user: 1 }, { unique: true });
staffSchema.index({ user: 1, status: 1 });
const SocietyStaff = model$5('SocietyStaff', staffSchema);

const buildingSchema = new Schema$5(
  {
    society: { type: ObjectId$5, ref: 'Society', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    floors: { type: Number, min: 0, max: 200, default: 0 },
    description: { type: String, maxlength: 300 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
buildingSchema.index({ society: 1, name: 1 }, { unique: true });
const Building = model$5('Building', buildingSchema);

const flatSchema = new Schema$5(
  {
    society: { type: ObjectId$5, ref: 'Society', required: true },
    building: { type: ObjectId$5, ref: 'Building', required: true },
    number: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 },
    floor: { type: Number, min: -5, max: 200 },
    areaSqft: { type: Number, min: 0 },
    category: { type: String, trim: true, maxlength: 40 },
    maintenanceAmountPaise: { type: Number, min: 0 },
    occupancy: { type: String, enum: ['vacant', 'owner_occupied', 'rented'], default: 'vacant' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
flatSchema.index({ society: 1, building: 1, number: 1 }, { unique: true });
flatSchema.index({ society: 1, number: 1 });
const Flat = model$5('Flat', flatSchema);

const membershipSchema = new Schema$5(
  {
    society: { type: ObjectId$5, ref: 'Society', required: true },
    user: { type: ObjectId$5, ref: 'User', required: true },
    building: { type: ObjectId$5, ref: 'Building', required: true },
    flat: { type: ObjectId$5, ref: 'Flat', required: true },
    residentType: { type: String, enum: ['owner', 'tenant', 'family'], required: true },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended', 'cancelled'], default: 'pending' },
    note: { type: String, maxlength: 500 },
    decisionReason: { type: String, maxlength: 500 },
    decidedBy: { type: ObjectId$5, ref: 'User' },
    decidedAt: Date,
    // A pending/approved membership is "live"; at most one live membership per user per flat.
    live: { type: Boolean, default: true },
  },
  { timestamps: true },
);
membershipSchema.index({ user: 1, flat: 1 }, { unique: true, partialFilterExpression: { live: true } });
membershipSchema.index({ society: 1, status: 1, createdAt: -1 });
membershipSchema.index({ user: 1, status: 1 });
const SocietyMembership = model$5('SocietyMembership', membershipSchema);

/** PropertyOwnership / Tenancy record — the history of who held which unit. */
const occupancySchema = new Schema$5(
  {
    society: { type: ObjectId$5, ref: 'Society', required: true },
    flat: { type: ObjectId$5, ref: 'Flat', required: true },
    user: { type: ObjectId$5, ref: 'User', required: true },
    membership: { type: ObjectId$5, ref: 'SocietyMembership' },
    kind: { type: String, enum: ['owner', 'tenant', 'family'], required: true },
    startDate: { type: Date, default: Date.now },
    endDate: Date,
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
occupancySchema.index({ society: 1, flat: 1, active: 1 });
const PropertyOccupancy = model$5('PropertyOccupancy', occupancySchema);

const { Schema: Schema$4, model: model$4 } = mongoose;
const ObjectId$4 = Schema$4.Types.ObjectId;

const COMPLAINT_STATUSES = ['pending', 'assigned', 'in_progress', 'resolved', 'closed', 'rejected'];
const COMPLAINT_TRANSITIONS = {
  pending: ['assigned', 'in_progress', 'rejected'],
  assigned: ['in_progress', 'resolved', 'rejected'],
  in_progress: ['resolved', 'assigned'],
  resolved: ['closed', 'in_progress'],
  closed: [],
  rejected: [],
};

const timelineEntry = new Schema$4(
  {
    status: String,
    note: { type: String, maxlength: 2000 },
    by: { type: ObjectId$4, ref: 'User' },
    byRole: { type: String, enum: ['resident', 'staff', 'system'] },
    at: { type: Date, default: Date.now },
  },
  { _id: true },
);

const complaintSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society', required: true },
    ticketNumber: { type: String, required: true },
    raisedBy: { type: ObjectId$4, ref: 'User', required: true },
    membership: { type: ObjectId$4, ref: 'SocietyMembership', required: true },
    flat: { type: ObjectId$4, ref: 'Flat' },
    category: { type: ObjectId$4, ref: 'ServiceCategory', required: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, required: true, trim: true, maxlength: 4000 },
    priority: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' },
    media: [{ type: ObjectId$4, ref: 'UploadedMedia' }],
    status: { type: String, enum: COMPLAINT_STATUSES, default: 'pending' },
    currentAssignment: { type: ObjectId$4, ref: 'ComplaintAssignment' },
    timeline: [timelineEntry],
    resolvedAt: Date,
    closedAt: Date,
  },
  { timestamps: true },
);
complaintSchema.index({ society: 1, ticketNumber: 1 }, { unique: true });
complaintSchema.index({ society: 1, status: 1, createdAt: -1 });
complaintSchema.index({ raisedBy: 1, createdAt: -1 });
const Complaint = model$4('Complaint', complaintSchema);

const assignmentSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society', required: true },
    complaint: { type: ObjectId$4, ref: 'Complaint', required: true, index: true },
    assigneeType: { type: String, enum: ['staff', 'vendor'], required: true },
    assigneeName: { type: String, required: true, maxlength: 120 },
    assigneePhone: String,
    staffUser: { type: ObjectId$4, ref: 'User' },
    note: { type: String, maxlength: 1000 },
    assignedBy: { type: ObjectId$4, ref: 'User', required: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
const ComplaintAssignment = model$4('ComplaintAssignment', assignmentSchema);

const announcementSchema = new Schema$4(
  {
    scope: { type: String, enum: ['society', 'platform'], required: true },
    society: { type: ObjectId$4, ref: 'Society' },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, required: true, maxlength: 8000 },
    category: { type: String, enum: ['general', 'maintenance', 'meeting', 'event', 'finance', 'security', 'emergency'], default: 'general' },
    important: { type: Boolean, default: false },
    attachments: [{ type: ObjectId$4, ref: 'UploadedMedia' }],
    status: { type: String, enum: ['published', 'archived'], default: 'published' },
    eventDate: Date,
    createdBy: { type: ObjectId$4, ref: 'User', required: true },
  },
  { timestamps: true },
);
announcementSchema.index({ society: 1, status: 1, createdAt: -1 });
announcementSchema.index({ scope: 1, status: 1, createdAt: -1 });
const Announcement = model$4('Announcement', announcementSchema);

const postSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society', required: true },
    author: { type: ObjectId$4, ref: 'User', required: true },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
    media: [{ type: ObjectId$4, ref: 'UploadedMedia' }],
    official: { type: Boolean, default: false },
    likes: [{ type: ObjectId$4, ref: 'User' }],
    likeCount: { type: Number, default: 0 },
    commentCount: { type: Number, default: 0 },
    reportCount: { type: Number, default: 0 },
    status: { type: String, enum: ['published', 'hidden', 'removed'], default: 'published' },
    moderatedBy: { type: ObjectId$4, ref: 'User' },
    moderationNote: String,
  },
  { timestamps: true },
);
postSchema.index({ society: 1, status: 1, createdAt: -1 });
const CommunityPost = model$4('CommunityPost', postSchema);

const commentSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society', required: true },
    post: { type: ObjectId$4, ref: 'CommunityPost', required: true },
    author: { type: ObjectId$4, ref: 'User', required: true },
    body: { type: String, required: true, trim: true, maxlength: 2000 },
    status: { type: String, enum: ['published', 'hidden', 'removed'], default: 'published' },
  },
  { timestamps: true },
);
commentSchema.index({ post: 1, createdAt: 1 });
const Comment = model$4('Comment', commentSchema);

const pollSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society', required: true },
    question: { type: String, required: true, trim: true, maxlength: 300 },
    // Voting: an optional note under the question, and the result staff publish after the vote ends.
    description: { type: String, trim: true, maxlength: 2000 },
    options: [
      {
        label: { type: String, required: true, trim: true, maxlength: 120 },
        votes: { type: Number, default: 0 },
      },
    ],
    closesAt: Date,
    status: { type: String, enum: ['open', 'closed', 'removed'], default: 'open' },
    totalVotes: { type: Number, default: 0 },
    closedAt: Date,
    closedBy: { type: ObjectId$4, ref: 'User' },
    result: { type: String, trim: true, maxlength: 2000 },
    resultPublishedAt: Date,
    resultBy: { type: ObjectId$4, ref: 'User' },
    createdBy: { type: ObjectId$4, ref: 'User', required: true },
  },
  { timestamps: true },
);
pollSchema.index({ society: 1, status: 1, createdAt: -1 });
const Poll = model$4('Poll', pollSchema);

const pollVoteSchema = new Schema$4(
  {
    poll: { type: ObjectId$4, ref: 'Poll', required: true },
    society: { type: ObjectId$4, ref: 'Society', required: true },
    user: { type: ObjectId$4, ref: 'User', required: true },
    flat: { type: ObjectId$4, ref: 'Flat' },
    option: { type: ObjectId$4, required: true },
  },
  { timestamps: true },
);
pollVoteSchema.index({ poll: 1, user: 1 }, { unique: true });
const PollVote = model$4('PollVote', pollVoteSchema);

const contentReportSchema = new Schema$4(
  {
    society: { type: ObjectId$4, ref: 'Society' },
    targetType: { type: String, enum: ['post', 'comment', 'property', 'marketplace', 'service'], required: true },
    targetId: { type: ObjectId$4, required: true },
    reporter: { type: ObjectId$4, ref: 'User', required: true },
    reason: { type: String, required: true, maxlength: 500 },
    status: { type: String, enum: ['open', 'actioned', 'dismissed'], default: 'open' },
    resolvedBy: { type: ObjectId$4, ref: 'User' },
    resolvedAt: Date,
  },
  { timestamps: true },
);
contentReportSchema.index({ targetType: 1, targetId: 1, reporter: 1 }, { unique: true });
contentReportSchema.index({ society: 1, status: 1 });
const ContentReport = model$4('ContentReport', contentReportSchema);

const { Schema: Schema$3, model: model$3 } = mongoose;
const ObjectId$3 = Schema$3.Types.ObjectId;

const moderation$1 = {
  moderationStatus: { type: String, enum: ['pending', 'approved', 'rejected', 'removed'], default: 'pending' },
  moderationNote: { type: String, maxlength: 500 },
  moderatedBy: { type: ObjectId$3, ref: 'User' },
  moderatedAt: Date,
  reportCount: { type: Number, default: 0 },
};

const propertySchema = new Schema$3(
  {
    owner: { type: ObjectId$3, ref: 'User', required: true },
    society: { type: ObjectId$3, ref: 'Society' },
    listingType: { type: String, enum: ['sale', 'rent'], required: true },
    propertyType: { type: String, enum: ['apartment', 'house', 'plot', 'commercial', 'room'], required: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 5000 },
    pricePaise: { type: Number, required: true, min: 0 },
    areaSqft: { type: Number, min: 0 },
    bedrooms: { type: Number, min: 0, max: 50 },
    bathrooms: { type: Number, min: 0, max: 50 },
    furnishing: { type: String, enum: ['unfurnished', 'semi_furnished', 'furnished'] },
    amenities: [{ type: String, maxlength: 60 }],
    locality: { type: String, trim: true, maxlength: 120 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    address: { type: String, trim: true, maxlength: 300 },
    photos: [{ type: ObjectId$3, ref: 'UploadedMedia' }],
    contactName: { type: String, trim: true, maxlength: 120 },
    contactPhone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
    whatsappAvailable: { type: Boolean, default: true },
    availability: { type: String, enum: ['available', 'sold', 'rented', 'inactive'], default: 'available' },
    ...moderation$1,
  },
  { timestamps: true },
);
propertySchema.index({ moderationStatus: 1, availability: 1, city: 1, listingType: 1, pricePaise: 1 });
propertySchema.index({ owner: 1, createdAt: -1 });
propertySchema.index({ society: 1, moderationStatus: 1 });
propertySchema.index({ title: 'text', locality: 'text', city: 'text', description: 'text' });
const PropertyListing = model$3('PropertyListing', propertySchema);

const marketplaceSchema = new Schema$3(
  {
    seller: { type: ObjectId$3, ref: 'User', required: true },
    society: { type: ObjectId$3, ref: 'Society' },
    visibility: { type: String, enum: ['public', 'society'], default: 'public' },
    category: { type: ObjectId$3, ref: 'ServiceCategory', required: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 3000 },
    pricePaise: { type: Number, required: true, min: 0 },
    negotiable: { type: Boolean, default: false },
    condition: { type: String, enum: ['new', 'like_new', 'good', 'fair'], default: 'good' },
    locality: { type: String, trim: true, maxlength: 120 },
    city: { type: String, trim: true, maxlength: 80 },
    photos: [{ type: ObjectId$3, ref: 'UploadedMedia' }],
    contactName: { type: String, trim: true, maxlength: 120 },
    contactPhone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
    whatsappAvailable: { type: Boolean, default: true },
    status: { type: String, enum: ['active', 'sold', 'inactive'], default: 'active' },
    ...moderation$1,
  },
  { timestamps: true },
);
marketplaceSchema.index({ moderationStatus: 1, status: 1, category: 1, createdAt: -1 });
marketplaceSchema.index({ seller: 1, createdAt: -1 });
marketplaceSchema.index({ society: 1, moderationStatus: 1 });
marketplaceSchema.index({ title: 'text', description: 'text', locality: 'text' });
const MarketplaceListing = model$3('MarketplaceListing', marketplaceSchema);

/** A service offered by a resident or a local provider (plumber, tutor, cook …). Reviewed like other listings. */
const OFFER_PRICE_TYPES = ['fixed', 'starting_from', 'per_hour', 'per_visit', 'on_quote'];
const serviceOfferSchema = new Schema$3(
  {
    provider: { type: ObjectId$3, ref: 'User', required: true },
    // Set only when the provider has an approved membership: drives moderation (society admin) and society-only visibility.
    society: { type: ObjectId$3, ref: 'Society' },
    category: { type: ObjectId$3, ref: 'ServiceCategory', required: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 3000 },
    priceType: { type: String, enum: OFFER_PRICE_TYPES, required: true },
    pricePaise: { type: Number, min: 0, validate: { validator: (v) => v === undefined || v === null || Number.isInteger(v), message: 'Price must be whole paise' } },
    experienceYears: { type: Number, min: 0, max: 60 },
    serviceArea: { type: String, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    availabilityNote: { type: String, trim: true, maxlength: 120 },
    photos: [{ type: ObjectId$3, ref: 'UploadedMedia' }],
    contactName: { type: String, trim: true, maxlength: 120 },
    contactPhone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
    whatsappAvailable: { type: Boolean, default: true },
    visibility: { type: String, enum: ['public', 'society'], default: 'public' },
    status: { type: String, enum: ['active', 'paused'], default: 'active' },
    // Copied from the vendor's shop location (PUT /vendor/shop) for "near me" search; absent when the shop has none.
    location: geoPointField(),
    locationLabel: { type: String, trim: true, maxlength: 200 },
    ...moderation$1,
  },
  { timestamps: true },
);
serviceOfferSchema.index({ moderationStatus: 1, status: 1, category: 1, createdAt: -1 });
// 2dsphere indexes skip documents without the field, so services without a location never break it.
serviceOfferSchema.index({ location: '2dsphere' });
serviceOfferSchema.index({ provider: 1, createdAt: -1 });
serviceOfferSchema.index({ society: 1, moderationStatus: 1 });
const ServiceOffer = model$3('ServiceOffer', serviceOfferSchema);

/**
 * Vendor KYC. PAN, Aadhaar and bank account numbers are stored AES-256-GCM encrypted (KYC_ENCRYPTION_KEY) with only
 * the last 4 characters in clear for display. Document photos are private uploads (purpose "kyc").
 */
const KYC_STATUSES = ['not_submitted', 'pending', 'approved', 'rejected'];
/**
 * Cashfree Easy Split "Vendor line of business" (sent as kyc_details.business_type — Cashfree refuses a vendor
 * without it). Exact strings from Cashfree's Add Vendor guide; regulated lines (NBFC, chit funds, wallets, broking,
 * gaming) are left out — they need extra licences NIVASA vendors don't have. Keep in sync with
 * Admin_Panel/src/lib/vendorOnboarding.js and Adda_App/src/lib/cashfree.js (skills/cashfree-payments).
 */
const CF_LINES_OF_BUSINESS = [
  'Professional Services (Doctors, Lawyers, Architects, CAs, and other Professionals)',
  'Retail and Shopping',
  'Real Estate, Housing, Rentals',
  'Grocery',
  'Food and Beverages',
  'E-commerce',
  'Readymade',
  'Pharmacy',
  'Health care',
  'Education',
  'Travel and Hospitality',
  'Logistics',
  'Utilities',
  'Telecom',
  'Jewellery',
  'Pan shop',
  'Digital Goods',
  'SaaS',
  'B2B',
  'Society/Trust/Club/Association',
  'Miscellaneous',
];
const GSTIN_RX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const vendorProfileSchema = new Schema$3(
  {
    user: { type: ObjectId$3, ref: 'User', required: true, unique: true },
    businessName: { type: String, trim: true, maxlength: 120 },
    businessType: { type: String, enum: ['individual', 'business'], default: 'individual' },
    lineOfBusiness: { type: String, enum: CF_LINES_OF_BUSINESS },
    gstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
    city: { type: String, trim: true, maxlength: 80 },
    address: { type: String, trim: true, maxlength: 300 },
    panEnc: { type: String, select: false },
    panLast4: String,
    aadhaarEnc: { type: String, select: false },
    aadhaarLast4: String,
    bankAccountHolder: { type: String, trim: true, maxlength: 120 },
    bankAccountEnc: { type: String, select: false },
    bankAccountLast4: String,
    bankIfsc: { type: String, trim: true, maxlength: 11 },
    bankName: { type: String, trim: true, maxlength: 120 },
    panPhoto: { type: ObjectId$3, ref: 'UploadedMedia' },
    aadhaarFront: { type: ObjectId$3, ref: 'UploadedMedia' },
    aadhaarBack: { type: ObjectId$3, ref: 'UploadedMedia' },
    consentAt: Date,
    kycStatus: { type: String, enum: KYC_STATUSES, default: 'not_submitted' },
    kycNote: { type: String, maxlength: 500 },
    submittedAt: Date,
    reviewedBy: { type: ObjectId$3, ref: 'User' },
    reviewedAt: Date,
    // Shop shown on the vendor's services: name, public logo (purpose "vendor_logo") and location.
    shopName: { type: String, trim: true, maxlength: 80 },
    logo: { type: ObjectId$3, ref: 'UploadedMedia' },
    location: geoPointField(),
    locationLabel: { type: String, trim: true, maxlength: 200 },
    // Set by Master Admin per vendor (basis points). Commission is added ON TOP of the vendor's price; the member
    // discount is a share OF that commission given back when the member taps "Apply discount".
    commissionBps: { type: Number, min: 0, max: 10000, default: 0 },
    memberDiscountBps: { type: Number, min: 0, max: 10000, default: 0 },
    // Set when a Master Admin / sub-admin created the vendor or typed in the KYC (skills/admin-vendor-onboarding).
    createdBy: { type: ObjectId$3, ref: 'User' },
    // Owner only: share of NIVASA's net (commission − member discount) earned by the sub-admin who added this vendor
    // (skills/subadmin-earnings). Copied onto each payment when it is recorded, so later changes never rewrite history.
    subAdminShareBps: { type: Number, min: 0, max: 10000, default: 0 },
    kycSubmittedBy: { type: ObjectId$3, ref: 'User' },
    // Cashfree Easy Split vendor account (created on KYC approval) — needed for online payments to this vendor.
    payout: {
      provider: { type: String, enum: ['cashfree'] },
      cfVendorId: String,
      status: { type: String, enum: ['not_created', 'pending', 'active', 'failed', 'blocked'], default: 'not_created' },
      providerStatus: String,
      message: { type: String, maxlength: 300 },
      updatedAt: Date,
      // Hash of the details last sent to Cashfree; a change (email, bank, line of business, GSTIN) is sent as an update.
      syncedHash: { type: String, select: false },
      // KYC files uploaded to Cashfree (vendor-docs API) and Cashfree's verdict on each.
      docs: [{ _id: false, docType: String, media: { type: ObjectId$3, ref: 'UploadedMedia' }, status: String, remarks: String, at: Date }],
    },
  },
  { timestamps: true },
);
vendorProfileSchema.index({ kycStatus: 1, submittedAt: -1 });
const VendorProfile = model$3('VendorProfile', vendorProfileSchema);

/** A member books a vendor's service. Cash collected in person is recorded by the vendor ("mark as paid"). */
const BOOKING_TRANSITIONS = {
  requested: ['accepted', 'declined', 'cancelled'],
  accepted: ['completed', 'cancelled'],
  declined: [],
  cancelled: [],
  completed: [],
};
const serviceBookingSchema = new Schema$3(
  {
    offer: { type: ObjectId$3, ref: 'ServiceOffer', required: true },
    vendor: { type: ObjectId$3, ref: 'User', required: true },
    customer: { type: ObjectId$3, ref: 'User', required: true },
    // Snapshots: what was offered at the time of booking.
    offerTitle: { type: String, required: true, maxlength: 140 },
    priceType: { type: String, enum: OFFER_PRICE_TYPES },
    pricePaise: Number,
    preferredDate: { type: String, required: true },
    preferredTime: String,
    address: { type: String, required: true, trim: true, maxlength: 300 },
    note: { type: String, trim: true, maxlength: 500 },
    customerName: { type: String, maxlength: 120 },
    customerPhone: { type: String, match: /^[6-9]\d{9}$/ },
    // Pricing snapshot taken when the booking is made (pricingVersion 2): member price = vendor price + commission;
    // payable = member price − discount. pricePaise = the member price (what the member was shown).
    // Bookings made before (no pricingVersion) keep their old fields and numbers.
    pricingVersion: Number,
    vendorPricePaise: Number,
    commissionBps: { type: Number, min: 0, max: 10000, default: 0 },
    commissionPaise: Number,
    memberPricePaise: Number,
    discountBps: { type: Number, min: 0, max: 10000, default: 0 },
    discountPaise: { type: Number, min: 0, default: 0 },
    // Member wallet applied (NIVASA pays it, like the discount) and the rest of the wallet that ended with it.
    walletPaise: { type: Number, min: 0, default: 0 },
    walletLapsedPaise: { type: Number, min: 0, default: 0 },
    walletRefundedAt: Date,
    payablePaise: Number,
    status: { type: String, enum: Object.keys(BOOKING_TRANSITIONS), default: 'requested' },
    timeline: [{ status: String, note: String, by: { type: ObjectId$3, ref: 'User' }, at: { type: Date, default: Date.now } }],
    payment: {
      status: { type: String, enum: ['unpaid', 'paid', 'refund_pending', 'refunded'], default: 'unpaid' },
      method: { type: String, enum: ['cash', 'online'] },
      providerOrderId: String,
      refundedAt: Date,
      amountPaise: { type: Number, min: 0, validate: { validator: (v) => v === undefined || v === null || Number.isInteger(v), message: 'Amount must be whole paise' } },
      paidAt: Date,
      markedBy: { type: ObjectId$3, ref: 'User' },
      note: { type: String, maxlength: 300 },
      // Settlement, fixed when payment is recorded (amountPaise = cash received):
      // netToPlatform = commission − discount − wallet; vendorEarnings = cash − netToPlatform.
      // platformOwesVendor = what NIVASA still owes the vendor (wallet beyond its own commission) = max(0, −net).
      discountPaise: Number,
      walletPaise: Number,
      platformOwesVendorPaise: Number,
      grossPaise: Number,
      commissionBps: Number,
      commissionPaise: Number,
      netToPlatformPaise: Number,
      vendorEarningsPaise: Number,
      // Sub-admin share of netToPlatform (vendor added by a sub-admin), fixed with the payment.
      subAdmin: { type: ObjectId$3, ref: 'User' },
      subAdminShareBps: Number,
      subAdminSharePaise: Number,
    },
  },
  { timestamps: true },
);
serviceBookingSchema.index({ vendor: 1, status: 1, createdAt: -1 });
serviceBookingSchema.index({ 'payment.subAdmin': 1, 'payment.status': 1 }, { partialFilterExpression: { 'payment.subAdmin': { $exists: true } } });
serviceBookingSchema.index({ customer: 1, createdAt: -1 });
serviceBookingSchema.index({ offer: 1, customer: 1, status: 1 });
const ServiceBooking = model$3('ServiceBooking', serviceBookingSchema);

/**
 * Gate security. A visitor (guest) of a flat: pre-registered by a member (status "expected") or added at the gate by a
 * gateman (walk-in: "approved" or "inside"). Status machine (every update query carries a status guard):
 * expected → approved | rejected | cancelled;  approved → inside | cancelled | rejected;  inside → exited.
 */
const VISITOR_STATUSES = ['expected', 'approved', 'rejected', 'cancelled', 'inside', 'exited'];
const visitorSchema = new Schema$3(
  {
    society: { type: ObjectId$3, ref: 'Society', required: true },
    flat: { type: ObjectId$3, ref: 'Flat', required: true },
    building: { type: ObjectId$3, ref: 'Building', required: true },
    host: { type: ObjectId$3, ref: 'User' },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    phone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
    purpose: { type: String, trim: true, maxlength: 120 },
    expectedDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    expectedIn: String,
    expectedOut: String,
    status: { type: String, enum: VISITOR_STATUSES, default: 'expected' },
    entryAt: Date,
    exitAt: Date,
    createdBy: { type: ObjectId$3, ref: 'User', required: true },
    createdByRole: { type: String, enum: ['member', 'gateman'], required: true },
    approvedBy: { type: ObjectId$3, ref: 'User' },
    approvedAt: Date,
    rejectedReason: { type: String, maxlength: 300 },
    enteredBy: { type: ObjectId$3, ref: 'User' },
    exitedBy: { type: ObjectId$3, ref: 'User' },
    cancelledAt: Date,
  },
  { timestamps: true },
);
visitorSchema.index({ society: 1, expectedDate: 1, status: 1 });
visitorSchema.index({ society: 1, flat: 1, expectedDate: -1 });
visitorSchema.index({ society: 1, status: 1, updatedAt: -1 });
const Visitor = model$3('Visitor', visitorSchema);

/** A note from a gateman to one member (optionally about a visitor). Only that member ever sees it. */
const gateNoteSchema = new Schema$3(
  {
    society: { type: ObjectId$3, ref: 'Society', required: true },
    gateman: { type: ObjectId$3, ref: 'User', required: true },
    member: { type: ObjectId$3, ref: 'User', required: true },
    visitor: { type: ObjectId$3, ref: 'Visitor' },
    text: { type: String, required: true, trim: true, maxlength: 500 },
    readAt: Date,
  },
  { timestamps: true },
);
gateNoteSchema.index({ society: 1, member: 1, createdAt: -1 });
gateNoteSchema.index({ society: 1, gateman: 1, createdAt: -1 });
const GateNote = model$3('GateNote', gateNoteSchema);

/**
 * "Boost" a property or service: the vendor picks a location and a number of days; the platform reviews it.
 * Approved campaigns run from approval for `days` and show first (marked Sponsored) in that category and city.
 */
const AD_KINDS = ['property', 'service'];
const adCampaignSchema = new Schema$3(
  {
    vendor: { type: ObjectId$3, ref: 'User', required: true },
    kind: { type: String, enum: AD_KINDS, required: true },
    listing: { type: ObjectId$3, required: true },
    listingTitle: { type: String, maxlength: 140 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    area: { type: String, trim: true, maxlength: 120 },
    days: { type: Number, required: true, min: 1, max: 30 },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
    reviewNote: { type: String, maxlength: 500 },
    reviewedBy: { type: ObjectId$3, ref: 'User' },
    reviewedAt: Date,
    startsAt: Date,
    endsAt: Date,
  },
  { timestamps: true },
);
adCampaignSchema.index({ status: 1, kind: 1, endsAt: 1 });
adCampaignSchema.index({ vendor: 1, createdAt: -1 });
adCampaignSchema.index({ listing: 1, status: 1 });
const AdCampaign = model$3('AdCampaign', adCampaignSchema);

// ---------- Online checkout + products (skills/cashfree-payments, skills/vendor-products) ----------
const GATEWAY_KINDS = ['invoice', 'facility', 'booking', 'order'];
const GATEWAY_PREFIX = { invoice: 'inv', facility: 'fac', booking: 'bkg', order: 'ord' };
const GATEWAY_ORDER_ID = /^(inv|fac|bkg|ord)_[a-f0-9]{24}$/;
const CHECKOUT_MINUTES = 30;
const gatewayOrderSchema = new mongoose.Schema(
  {
    orderId: { type: String, required: true, unique: true },
    provider: { type: String, default: 'cashfree' },
    mode: String,
    kind: { type: String, enum: GATEWAY_KINDS, required: true },
    ref: { type: mongoose.Schema.Types.ObjectId, required: true },
    society: { type: mongoose.Schema.Types.ObjectId, ref: 'Society' },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amountPaise: { type: Number, required: true, min: 100, validate: { validator: Number.isInteger, message: 'Amount must be whole paise' } },
    splits: [{ vendorId: String, amountPaise: Number, _id: false }],
    sessionId: { type: String, select: false },
    status: { type: String, enum: ['created', 'paid', 'expired', 'amount_mismatch'], default: 'created' },
    providerPaymentId: String,
    method: String,
    paidAt: Date,
    lastError: { type: String, maxlength: 300 },
    expiresAt: Date,
    // purpose "cancel" refunds change the order/booking; "duplicate" refunds only return a second payment.
    refunds: [{ refundId: String, amountPaise: Number, status: String, purpose: String, note: String, at: Date, updatedAt: Date, _id: false }],
  },
  { timestamps: true },
);
gatewayOrderSchema.index({ kind: 1, ref: 1, status: 1 });
gatewayOrderSchema.index({ user: 1, createdAt: -1 });
const GatewayOrder = mongoose.model('GatewayOrder', gatewayOrderSchema);

const PRODUCT_LIMIT = 200;
const productSchema = new mongoose.Schema(
  {
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceCategory', required: true },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, trim: true, maxlength: 3000 },
    photos: [{ type: mongoose.Schema.Types.ObjectId, ref: 'UploadedMedia' }],
    // The vendor's own price per unit (paise). Members see vendor price + commission.
    pricePaise: { type: Number, required: true, min: 100, validate: { validator: Number.isInteger, message: 'Price must be whole paise' } },
    unit: { type: String, trim: true, maxlength: 40 },
    stock: { type: Number, required: true, min: 0, default: 0, validate: { validator: Number.isInteger, message: 'Stock must be a whole number' } },
    maxPerOrder: { type: Number, min: 1, max: 100, default: 10 },
    delivery: { type: Boolean, default: true },
    pickup: { type: Boolean, default: false },
    deliveryChargePaise: { type: Number, min: 0, default: 0, validate: { validator: Number.isInteger, message: 'Charge must be whole paise' } },
    city: { type: String, trim: true, maxlength: 80 },
    status: { type: String, enum: ['active', 'paused'], default: 'active' },
    location: geoPointField(),
    locationLabel: { type: String, trim: true, maxlength: 200 },
    ...moderation$1,
  },
  { timestamps: true },
);
productSchema.index({ moderationStatus: 1, status: 1, category: 1, createdAt: -1 });
productSchema.index({ location: '2dsphere' });
productSchema.index({ vendor: 1, createdAt: -1 });
const Product = mongoose.model('Product', productSchema);

/** Product order: one product × quantity. Every status change carries a status guard. */
const ORDER_TRANSITIONS = {
  awaiting_payment: ['placed', 'cancelled'],
  placed: ['confirmed', 'cancelled'],
  confirmed: ['packed', 'cancelled'],
  packed: ['shipped', 'ready_for_pickup', 'cancelled'],
  shipped: ['out_for_delivery', 'delivered'],
  out_for_delivery: ['delivered'],
  ready_for_pickup: ['delivered'],
  delivered: [],
  cancelled: [],
};
const MEMBER_CANCELLABLE = ['awaiting_payment', 'placed', 'confirmed'];
const productOrderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    vendor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Snapshots taken when the order is placed.
    title: { type: String, required: true, maxlength: 140 },
    unit: String,
    photo: { type: mongoose.Schema.Types.ObjectId, ref: 'UploadedMedia' },
    quantity: { type: Number, required: true, min: 1, max: 100 },
    vendorUnitPaise: Number,
    commissionBps: { type: Number, default: 0 },
    commissionUnitPaise: Number,
    memberUnitPaise: Number,
    discountBps: { type: Number, default: 0 },
    discountUnitPaise: { type: Number, default: 0 },
    vendorTotalPaise: Number,
    commissionPaise: Number,
    memberTotalPaise: Number,
    discountPaise: { type: Number, default: 0 },
    deliveryChargePaise: { type: Number, default: 0 },
    walletPaise: { type: Number, min: 0, default: 0 },
    walletLapsedPaise: { type: Number, min: 0, default: 0 },
    walletRefundedAt: Date,
    payablePaise: { type: Number, required: true, min: 0 },
    fulfilment: { type: String, enum: ['delivery', 'pickup'], required: true },
    address: { type: String, trim: true, maxlength: 300 },
    customerName: { type: String, maxlength: 120 },
    customerPhone: String,
    note: { type: String, trim: true, maxlength: 300 },
    shopName: String,
    pickupAddress: { type: String, maxlength: 300 },
    paymentMethod: { type: String, enum: ['cod', 'online'], required: true },
    status: { type: String, enum: Object.keys(ORDER_TRANSITIONS), required: true },
    timeline: [{ status: String, note: String, by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, at: { type: Date, default: Date.now }, _id: false }],
    cancelledBy: { type: String, enum: ['member', 'vendor', 'system'] },
    cancelReason: { type: String, maxlength: 300 },
    stockRestored: { type: Boolean, default: false },
    // Delivery partner (skills/delivery-partners): fee snapshotted at assignment; delivered with the customer's code.
    delivery: {
      partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      feePaise: Number,
      assignedAt: Date,
      deliveredAt: Date,
    },
    payment: {
      status: { type: String, enum: ['unpaid', 'paid', 'refund_pending', 'refunded'], default: 'unpaid' },
      method: { type: String, enum: ['cash', 'online'] },
      providerOrderId: String,
      amountPaise: Number,
      paidAt: Date,
      refundedAt: Date,
      // Settlement (same formula as service bookings): net = commission − discount − wallet; vendorEarnings = amount − net.
      grossPaise: Number,
      discountPaise: Number,
      walletPaise: Number,
      platformOwesVendorPaise: Number,
      commissionBps: Number,
      commissionPaise: Number,
      netToPlatformPaise: Number,
      vendorEarningsPaise: Number,
      subAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      subAdminShareBps: Number,
      subAdminSharePaise: Number,
    },
  },
  { timestamps: true },
);
productOrderSchema.index({ vendor: 1, status: 1, createdAt: -1 });
productOrderSchema.index({ 'payment.subAdmin': 1, 'payment.status': 1 }, { partialFilterExpression: { 'payment.subAdmin': { $exists: true } } });
productOrderSchema.index({ customer: 1, createdAt: -1 });
productOrderSchema.index({ 'delivery.partner': 1, status: 1, updatedAt: -1 }, { partialFilterExpression: { 'delivery.partner': { $exists: true } } });
productOrderSchema.index({ status: 1, createdAt: 1 });
productOrderSchema.index({ vendor: 1, 'payment.status': 1, 'payment.paidAt': -1 });
const ProductOrder = mongoose.model('ProductOrder', productOrderSchema);

/**
 * Sub-admin withdrawal request (skills/subadmin-earnings). The owner pays it outside NIVASA (bank transfer / UPI) and
 * marks it paid with the reference — that is what takes the money out of the sub-admin's wallet. Never edited after a
 * decision; one open request per sub-admin (unique partial index).
 */
const subAdminPayoutSchema = new mongoose.Schema(
  {
    subAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amountPaise: { type: Number, required: true, min: 100, validate: { validator: Number.isInteger, message: 'Amount must be whole paise' } },
    status: { type: String, enum: ['requested', 'paid', 'rejected'], default: 'requested' },
    payTo: {
      method: { type: String, enum: ['bank', 'upi'], required: true },
      accountHolder: { type: String, maxlength: 120 },
      accountEnc: { type: String, select: false },
      accountLast4: String,
      ifsc: String,
      upiId: { type: String, maxlength: 100 },
    },
    note: { type: String, maxlength: 300 },
    reference: { type: String, maxlength: 100 },
    decisionNote: { type: String, maxlength: 300 },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    decidedAt: Date,
  },
  { timestamps: true },
);
subAdminPayoutSchema.index({ subAdmin: 1, createdAt: -1 });
subAdminPayoutSchema.index({ status: 1, createdAt: -1 });
subAdminPayoutSchema.index({ subAdmin: 1 }, { unique: true, partialFilterExpression: { status: 'requested' } });
const SubAdminPayout = mongoose.model('SubAdminPayout', subAdminPayoutSchema);

/**
 * Partner field visit (skills/partner-visits). Either assigned (owner / a Partner with visits.manage pre-enters the
 * society name, address and planned spot, and picks the Partner) or logged by the Partner on the spot. Marking it
 * visited stores the phone's GPS position at that moment (`visitLocation`, accuracy), the outcome and a note, plus
 * `distanceM` from the planned spot. A visited visit is never edited; an assigned one can be cancelled (kept).
 */
const VISIT_OUTCOMES = ['interested', 'not_interested', 'follow_up', 'not_available', 'other'];
const partnerVisitSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['assigned', 'visited', 'cancelled'], required: true },
    societyName: { type: String, required: true, maxlength: 120 },
    address: { type: String, maxlength: 300 },
    location: geoPointField(), // planned spot (assigned visits)
    locationLabel: { type: String, maxlength: 200 },
    instructions: { type: String, maxlength: 500 },
    dueDate: String, // YYYY-MM-DD (India)
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    visitedAt: Date,
    visitLocation: geoPointField(), // where the Partner was when they marked it visited
    visitLocationLabel: { type: String, maxlength: 200 },
    accuracyM: Number,
    distanceM: Number,
    outcome: { type: String, enum: VISIT_OUTCOMES },
    note: { type: String, maxlength: 1000 },
    cancelledAt: Date,
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelReason: { type: String, maxlength: 300 },
  },
  { timestamps: true },
);
partnerVisitSchema.index({ partner: 1, status: 1, createdAt: -1 });
partnerVisitSchema.index({ status: 1, createdAt: -1 });
const PartnerVisit = mongoose.model('PartnerVisit', partnerVisitSchema);


const { Schema: Schema$2, model: model$2 } = mongoose;
const ObjectId$2 = Schema$2.Types.ObjectId;

/** Admin-managed categories for complaints, service requests and marketplace items. society=null means platform-wide. */
const categorySchema = new Schema$2(
  {
    kind: { type: String, enum: ['complaint', 'service', 'marketplace', 'product'], required: true },
    society: { type: ObjectId$2, ref: 'Society', default: null },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    icon: { type: String, trim: true, maxlength: 60 },
    description: { type: String, maxlength: 300 },
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);
categorySchema.index({ kind: 1, society: 1, name: 1 }, { unique: true });
const ServiceCategory = model$2('ServiceCategory', categorySchema);

const SERVICE_REQUEST_TRANSITIONS = {
  requested: ['accepted', 'rejected', 'cancelled'],
  accepted: ['scheduled', 'completed', 'cancelled'],
  scheduled: ['completed', 'cancelled'],
  completed: [],
  rejected: [],
  cancelled: [],
};

const serviceRequestSchema = new Schema$2(
  {
    society: { type: ObjectId$2, ref: 'Society', required: true },
    user: { type: ObjectId$2, ref: 'User', required: true },
    membership: { type: ObjectId$2, ref: 'SocietyMembership', required: true },
    flat: { type: ObjectId$2, ref: 'Flat' },
    category: { type: ObjectId$2, ref: 'ServiceCategory', required: true },
    description: { type: String, required: true, maxlength: 2000 },
    preferredDate: String,
    preferredTime: String,
    status: { type: String, enum: Object.keys(SERVICE_REQUEST_TRANSITIONS), default: 'requested' },
    scheduledFor: Date,
    assigneeName: String,
    timeline: [{ status: String, note: String, by: { type: ObjectId$2, ref: 'User' }, at: { type: Date, default: Date.now } }],
  },
  { timestamps: true },
);
serviceRequestSchema.index({ society: 1, status: 1, createdAt: -1 });
serviceRequestSchema.index({ user: 1, createdAt: -1 });
const ServiceRequest = model$2('ServiceRequest', serviceRequestSchema);

const facilitySchema = new Schema$2(
  {
    society: { type: ObjectId$2, ref: 'Society', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, maxlength: 1000 },
    icon: { type: String, maxlength: 60 },
    feePaise: { type: Number, min: 0, default: 0 },
    capacity: { type: Number, min: 0 },
    openTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: '06:00' },
    closeTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: '22:00' },
    slotMinutes: { type: Number, enum: [30, 60, 90, 120, 180, 240], default: 60 },
    maxAdvanceDays: { type: Number, min: 1, max: 365, default: 30 },
    requiresApproval: { type: Boolean, default: false },
    rules: { type: String, maxlength: 2000 },
    active: { type: Boolean, default: true },
    // Incremented inside booking transactions so concurrent bookings of one facility conflict and serialize.
    bookingVersion: { type: Number, default: 0 },
  },
  { timestamps: true },
);
facilitySchema.index({ society: 1, name: 1 }, { unique: true });
const Facility = model$2('Facility', facilitySchema);

const bookingSchema = new Schema$2(
  {
    society: { type: ObjectId$2, ref: 'Society', required: true },
    facility: { type: ObjectId$2, ref: 'Facility', required: true },
    user: { type: ObjectId$2, ref: 'User', required: true },
    membership: { type: ObjectId$2, ref: 'SocietyMembership', required: true },
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    date: { type: String, required: true },
    feePaise: { type: Number, default: 0 },
    // Online fee payment (Cashfree). Office cash collection is not tracked here.
    payment: {
      status: { type: String, enum: ['unpaid', 'paid', 'refund_pending', 'refunded'], default: 'unpaid' },
      amountPaise: Number,
      providerOrderId: String,
      paidAt: Date,
      refundedAt: Date,
    },
    purpose: { type: String, maxlength: 300 },
    status: { type: String, enum: ['pending', 'confirmed', 'rejected', 'cancelled'], required: true },
    decisionReason: String,
    decidedBy: { type: ObjectId$2, ref: 'User' },
    cancelledAt: Date,
  },
  { timestamps: true },
);
bookingSchema.index({ facility: 1, start: 1, end: 1, status: 1 });
bookingSchema.index({ society: 1, date: 1 });
bookingSchema.index({ user: 1, start: -1 });
const FacilityBooking = model$2('FacilityBooking', bookingSchema);

const { Schema: Schema$1, model: model$1 } = mongoose;
const ObjectId$1 = Schema$1.Types.ObjectId;
const paise$1 = { type: Number, required: true, validate: { validator: Number.isInteger, message: 'Amounts must be integer paise' } };

/** Blocks in-place edits/deletes: financial history is corrected only through new adjustment entries. */
function immutablePlugin(schema, label) {
  const deny = function deny() {
    throw new Error(`${label} records are immutable; create an adjustment/reversal instead`);
  };
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
    schema.pre(op, deny);
  }
  schema.pre('save', function guard() {
    if (!this.isNew) throw new Error(`${label} records are immutable`);
  });
}

const counterSchema = new Schema$1({ _id: String, seq: { type: Number, default: 0 } });
const Counter = model$1('Counter', counterSchema);

/** Per-flat override lives on Flat.maintenanceAmountPaise; this records charge heads applied on every invoice. */
const chargeSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    calculation: { type: String, enum: ['fixed', 'per_sqft'], default: 'fixed' },
    amountPaise: { ...paise$1, min: 0 },
    // Optional restriction to a flat category (e.g. "2BHK"); empty applies to all flats.
    flatCategory: { type: String, trim: true, maxlength: 40 },
    active: { type: Boolean, default: true },
    createdBy: { type: ObjectId$1, ref: 'User' },
  },
  { timestamps: true },
);
const MaintenanceCharge = model$1('MaintenanceCharge', chargeSchema);

const invoiceSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true },
    flat: { type: ObjectId$1, ref: 'Flat', required: true },
    building: { type: ObjectId$1, ref: 'Building', required: true },
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    invoiceNumber: { type: String, required: true },
    lines: [{ label: { type: String, required: true }, amountPaise: { ...paise$1, min: 0 }, kind: { type: String, enum: ['charge', 'late_fee', 'adjustment'], default: 'charge' } }],
    totalPaise: { ...paise$1, min: 0 },
    paidPaise: { type: Number, default: 0, min: 0 },
    arrearsAtIssuePaise: { type: Number, default: 0 },
    status: { type: String, enum: ['unpaid', 'partially_paid', 'paid', 'cancelled'], default: 'unpaid' },
    dueDate: { type: Date, required: true },
    issuedAt: { type: Date, default: Date.now },
    paidAt: Date,
    lateFeeAppliedAt: Date,
    cancelledAt: Date,
    cancelReason: String,
    createdBy: { type: ObjectId$1, ref: 'User' },
    // Only one active (non-cancelled) invoice may exist per flat and period.
    active: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } },
);
invoiceSchema.virtual('balancePaise').get(function balance() {
  return this.status === 'cancelled' ? 0 : Math.max(0, (this.totalPaise || 0) - (this.paidPaise || 0));
});
invoiceSchema.virtual('overdue').get(function overdue() {
  return ['unpaid', 'partially_paid'].includes(this.status) && this.dueDate < new Date();
});
invoiceSchema.index({ society: 1, flat: 1, period: 1 }, { unique: true, partialFilterExpression: { active: true } });
invoiceSchema.index({ society: 1, invoiceNumber: 1 }, { unique: true });
invoiceSchema.index({ society: 1, period: 1, status: 1 });
invoiceSchema.index({ flat: 1, status: 1 });
const MaintenanceInvoice = model$1('MaintenanceInvoice', invoiceSchema);

const PAYMENT_TRANSITIONS = {
  created: ['authorized', 'captured', 'failed'],
  authorized: ['captured', 'failed'],
  captured: ['refunded', 'partially_refunded', 'reversed'],
  partially_refunded: ['refunded'],
  failed: [],
  refunded: [],
  reversed: [],
};

const paymentSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true },
    invoice: { type: ObjectId$1, ref: 'MaintenanceInvoice', required: true },
    flat: { type: ObjectId$1, ref: 'Flat', required: true },
    payer: { type: ObjectId$1, ref: 'User' },
    amountPaise: { ...paise$1, min: 1 },
    refundedPaise: { type: Number, default: 0 },
    // How much of this payment reduced the invoice balance vs. was received in excess (held for refund/adjustment).
    appliedPaise: { type: Number, default: 0 },
    unappliedPaise: { type: Number, default: 0 },
    channel: { type: String, enum: ['online', 'offline'], required: true },
    method: { type: String, enum: ['gateway', 'cash', 'bank_transfer', 'cheque', 'upi_direct'], required: true },
    provider: { type: String, enum: ['razorpay', 'cashfree', 'manual'], required: true },
    providerOrderId: String,
    providerPaymentId: String,
    providerMethod: String,
    status: { type: String, enum: Object.keys(PAYMENT_TRANSITIONS), default: 'created' },
    statusHistory: [{ status: String, at: { type: Date, default: Date.now }, source: String, note: String }],
    referenceNumber: { type: String, maxlength: 100 },
    paidOn: Date,
    note: { type: String, maxlength: 500 },
    recordedBy: { type: ObjectId$1, ref: 'User' },
    receipt: { type: ObjectId$1, ref: 'Receipt' },
    failureReason: String,
  },
  { timestamps: true },
);
paymentSchema.index({ providerOrderId: 1 }, { unique: true, partialFilterExpression: { providerOrderId: { $type: 'string' } } });
paymentSchema.index({ providerPaymentId: 1 }, { unique: true, partialFilterExpression: { providerPaymentId: { $type: 'string' } } });
paymentSchema.index({ society: 1, createdAt: -1 });
paymentSchema.index({ invoice: 1, status: 1 });
paymentSchema.index({ payer: 1, createdAt: -1 });
const Payment = model$1('Payment', paymentSchema);

const receiptSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true },
    receiptNumber: { type: String, required: true },
    payment: { type: ObjectId$1, ref: 'Payment', required: true, unique: true },
    invoice: { type: ObjectId$1, ref: 'MaintenanceInvoice', required: true },
    flat: { type: ObjectId$1, ref: 'Flat', required: true },
    issuedTo: { type: ObjectId$1, ref: 'User' },
    issuedToName: String,
    amountPaise: { ...paise$1, min: 1 },
    method: String,
    issuedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
receiptSchema.index({ society: 1, receiptNumber: 1 }, { unique: true });
const Receipt = model$1('Receipt', receiptSchema);

const expenseSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true },
    category: { type: String, required: true, trim: true, maxlength: 60 },
    vendor: { type: String, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500 },
    amountPaise: { ...paise$1, min: 1 },
    paidOn: { type: Date, required: true },
    account: { type: String, enum: ['bank', 'cash'], default: 'bank' },
    referenceNumber: { type: String, maxlength: 100 },
    attachments: [{ type: ObjectId$1, ref: 'UploadedMedia' }],
    status: { type: String, enum: ['recorded', 'voided'], default: 'recorded' },
    voidReason: String,
    voidedBy: { type: ObjectId$1, ref: 'User' },
    voidedAt: Date,
    recordedBy: { type: ObjectId$1, ref: 'User', required: true },
  },
  { timestamps: true },
);
expenseSchema.index({ society: 1, paidOn: -1 });
expenseSchema.index({ society: 1, category: 1 });
const Expense = model$1('Expense', expenseSchema);

const ledgerSchema = new Schema$1(
  {
    society: { type: ObjectId$1, ref: 'Society', required: true },
    date: { type: Date, required: true },
    direction: { type: String, enum: ['credit', 'debit'], required: true },
    amountPaise: { ...paise$1, min: 1 },
    account: { type: String, enum: ['bank', 'cash', 'gateway'], required: true },
    category: { type: String, required: true, maxlength: 60 },
    entryType: { type: String, enum: ['opening', 'maintenance_collection', 'other_income', 'expense', 'adjustment', 'reversal', 'refund'], required: true },
    sourceType: { type: String, enum: ['payment', 'expense', 'adjustment', 'society'], required: true },
    sourceId: { type: ObjectId$1 },
    reverses: { type: ObjectId$1, ref: 'FinancialLedgerEntry' },
    memo: { type: String, maxlength: 500 },
    createdBy: { type: ObjectId$1, ref: 'User' },
    // Idempotency key guarantees one ledger effect per business event (e.g. "payment:<id>:capture").
    eventKey: { type: String, required: true },
  },
  { timestamps: true },
);
ledgerSchema.index({ society: 1, eventKey: 1 }, { unique: true });
ledgerSchema.index({ society: 1, date: -1 });
ledgerSchema.index({ society: 1, entryType: 1, date: -1 });
immutablePlugin(ledgerSchema, 'Ledger');
const FinancialLedgerEntry = model$1('FinancialLedgerEntry', ledgerSchema);

const webhookEventSchema = new Schema$1(
  {
    provider: { type: String, required: true },
    eventId: { type: String, required: true },
    event: String,
    payloadHash: String,
    processedAt: Date,
    outcome: String,
  },
  { timestamps: true },
);
webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
const PaymentWebhookEvent = model$1('PaymentWebhookEvent', webhookEventSchema);

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const notificationSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    society: { type: ObjectId, ref: 'Society' },
    type: {
      type: String,
      enum: ['membership', 'announcement', 'complaint', 'bill', 'payment', 'reminder', 'booking', 'service', 'listing', 'community', 'system', 'vendor', 'ad', 'poll', 'visitor', 'order', 'wallet'],
      required: true,
    },
    title: { type: String, required: true, maxlength: 160 },
    body: { type: String, maxlength: 1000 },
    data: { route: String, id: String },
    readAt: Date,
    pushStatus: { type: String, enum: ['skipped', 'sent', 'failed', 'no_tokens'], default: 'skipped' },
  },
  { timestamps: true },
);
notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });
const Notification = model('Notification', notificationSchema);

const auditSchema = new Schema(
  {
    actor: { type: ObjectId, ref: 'User' },
    actorRole: String,
    society: { type: ObjectId, ref: 'Society' },
    action: { type: String, required: true },
    targetType: String,
    targetId: String,
    summary: { type: String, maxlength: 500 },
    changes: Schema.Types.Mixed,
    ip: String,
    hash: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
auditSchema.index({ society: 1, createdAt: -1 });
auditSchema.index({ action: 1, createdAt: -1 });
auditSchema.index({ actor: 1, createdAt: -1 });
immutablePlugin(auditSchema, 'Audit log');
const AuditLog = model('AuditLog', auditSchema);

const mediaSchema = new Schema(
  {
    owner: { type: ObjectId, ref: 'User' },
    society: { type: ObjectId, ref: 'Society' },
    purpose: { type: String, enum: ['complaint', 'post', 'property', 'marketplace', 'service', 'product', 'registration', 'expense', 'announcement', 'avatar', 'kyc', 'society_kyc', 'society_logo', 'vendor_logo', 'banner'], required: true },
    visibility: { type: String, enum: ['public', 'society', 'private'], required: true },
    storageKey: { type: String, required: true, unique: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    originalName: { type: String, maxlength: 200 },
    attachedTo: { type: String },
  },
  { timestamps: true },
);
const UploadedMedia = model('UploadedMedia', mediaSchema);

/** Distributed job lock: inserting a unique key claims a job run exactly once across restarts and instances. */
const jobLockSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    status: { type: String, enum: ['running', 'done', 'failed'], default: 'running' },
    detail: String,
    finishedAt: Date,
  },
  { timestamps: true },
);
const JobLock = model('JobLock', jobLockSchema);

const settingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    value: Schema.Types.Mixed,
    updatedBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
const PlatformSetting = model('PlatformSetting', settingSchema);

const models = /*#__PURE__*/Object.freeze(/*#__PURE__*/Object.defineProperty({
  __proto__: null,
  AdCampaign,
  Announcement,
  AuditLog,
  Building,
  COMPLAINT_STATUSES,
  COMPLAINT_TRANSITIONS,
  Comment,
  CommunityPost,
  Complaint,
  ComplaintAssignment,
  ContentReport,
  Counter,
  Expense,
  Facility,
  FacilityBooking,
  FinancialLedgerEntry,
  Flat,
  GateNote,
  JobLock,
  MaintenanceCharge,
  MaintenanceInvoice,
  MarketplaceListing,
  Notification,
  OTPChallenge,
  PAYMENT_TRANSITIONS,
  Payment,
  PaymentWebhookEvent,
  PlatformSetting,
  Poll,
  PollVote,
  PropertyListing,
  PropertyOccupancy,
  PushToken,
  Receipt,
  SERVICE_REQUEST_TRANSITIONS,
  ServiceCategory,
  ServiceBooking,
  ServiceRequest,
  Society,
  SocietyMembership,
  SocietyRegistration,
  SocietyStaff,
  UploadedMedia,
  User,
  UserSession,
  VendorProfile,
  Visitor,
  immutablePlugin
}, Symbol.toStringTag, { value: 'Module' }));

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new AppError(400, 'BAD_REQUEST', message, details);
const unauthorized = (message = 'Authentication required', code = 'UNAUTHORIZED') => new AppError(401, code, message);
const forbidden = (message = 'You do not have permission to perform this action', code = 'FORBIDDEN') => new AppError(403, code, message);
const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
const conflict = (message, code = 'CONFLICT') => new AppError(409, code, message);
const unavailable = (message, code = 'SERVICE_UNAVAILABLE') => new AppError(503, code, message);
const tooMany = (message, retryAfterSeconds) => new AppError(429, 'TOO_MANY_REQUESTS', message, retryAfterSeconds ? { retryAfterSeconds } : undefined);

/**
 * SMS OTP provider adapters. Each adapter sends a server-generated code; verification always happens
 * server-side against the stored hash. Providers never receive or return the hash.
 */
const providers = {
  // Development/test only. Delivers nothing — the code is OTP_TEST_CODE. Refused in production (see env.js).
  test: {
    name: 'test',
    available: () => env.otpTestEnabled,
    generate: () => env.OTP_TEST_CODE,
    async send() {
      return { delivered: false, testMode: true };
    },
  },
  msg91: {
    name: 'msg91',
    available: () => !!env.OTP_PROVIDER_API_KEY && !!env.MSG91_TEMPLATE_ID,
    async send(phone, code) {
      const res = await fetch('https://control.msg91.com/api/v5/flow', {
        method: 'POST',
        headers: { authkey: env.OTP_PROVIDER_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: env.MSG91_TEMPLATE_ID, short_url: '0', recipients: [{ mobiles: `91${phone}`, otp: code }] }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw unavailable('SMS provider rejected the request. Please try again shortly.', 'OTP_DELIVERY_FAILED');
      return { delivered: true };
    },
  },
  twilio: {
    name: 'twilio',
    available: () => !!env.OTP_PROVIDER_API_KEY && !!env.TWILIO_ACCOUNT_SID && !!env.TWILIO_FROM_NUMBER,
    async send(phone, code) {
      const body = new URLSearchParams({ To: `+91${phone}`, From: env.TWILIO_FROM_NUMBER, Body: `${code} is your AddaApp verification code. It expires in ${Math.round(env.OTP_TTL_SECONDS / 60)} minutes. Do not share it.` });
      const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.OTP_PROVIDER_API_KEY}`).toString('base64');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw unavailable('SMS provider rejected the request. Please try again shortly.', 'OTP_DELIVERY_FAILED');
      return { delivered: true };
    },
  },
};

function getOtpProvider() {
  const provider = providers[env.OTP_PROVIDER];
  if (!provider || !provider.available()) return null;
  return provider;
}

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const hmac = (secret, value) => crypto.createHmac('sha256', secret).update(Buffer.isBuffer(value) ? value : String(value)).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};
const randomCode = (length = 6) => String(crypto.randomInt(0, 10 ** length)).padStart(length, '0');
const shortCode = (length = 6) => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[crypto.randomInt(0, alphabet.length)];
  return out;
};

const isObjectId = (v) => mongoose.isValidObjectId(v) && String(new mongoose.Types.ObjectId(String(v))) === String(v);
const oid$1 = (v, label = 'id') => {
  if (!isObjectId(v)) throw badRequest(`Invalid ${label}`);
  return new mongoose.Types.ObjectId(String(v));
};
const orNotFound = (doc, what) => {
  if (!doc) throw notFound(what);
  return doc;
};

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Pagination with an allowlist of sortable fields. */
function paginate(query = {}, { sortable = ['createdAt'], defaultSort = '-createdAt', maxLimit = 100 } = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || 20));
  let sortKey = String(query.sort || defaultSort);
  const field = sortKey.replace(/^-/, '');
  if (!sortable.includes(field)) sortKey = defaultSort;
  const sort = { [sortKey.replace(/^-/, '')]: sortKey.startsWith('-') ? -1 : 1, _id: -1 };
  return { page, limit, skip: (page - 1) * limit, sort };
}

async function pagedFind(Model, filter, query, opts = {}) {
  const { page, limit, skip, sort } = paginate(query, opts);
  let q = Model.find(filter).sort(sort).skip(skip).limit(limit);
  if (opts.populate) for (const p of [].concat(opts.populate)) q = q.populate(p);
  if (opts.select) q = q.select(opts.select);
  const [items, total] = await Promise.all([q.lean({ virtuals: true }), Model.countDocuments(filter)]);
  return { items, page, limit, total, pages: Math.ceil(total / limit) };
}

/** Money is stored as integer paise. */
const toPaise = (rupees) => Math.round(Number(rupees) * 100);
const formatINR = (paise) => `₹${(Number(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plainINR = (paise) => `Rs. ${(Number(paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const IST_OFFSET = '+05:30';
const istDate = (dateStr, time = '00:00') => new Date(`${dateStr}T${time}:00${IST_OFFSET}`);
/** YYYY-MM-DD in IST for a Date. */
const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const currentPeriod = (d = new Date()) => istDay(d).slice(0, 7);
const periodLabel = (period) => {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const normalizePhone = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

/** API location { lat, lng, label? } ⇄ stored GeoJSON point + locationLabel. */
const toGeoPoint = (loc) => ({ type: 'Point', coordinates: [loc.lng, loc.lat] });
const presentLocation = (doc) => {
  const c = doc?.location?.coordinates;
  return Array.isArray(c) && c.length === 2 ? { lat: c[1], lng: c[0], label: doc.locationLabel || null } : null;
};
/** Update operators for a location input: an object sets it, null clears it. */
function locationOps(loc) {
  if (loc === null) return { $unset: { location: 1, locationLabel: 1 } };
  return loc.label ? { $set: { location: toGeoPoint(loc), locationLabel: loc.label } } : { $set: { location: toGeoPoint(loc) }, $unset: { locationLabel: 1 } };
}
/** Fields for a create: { location, locationLabel } or {} when no location was given. */
const locationFields = (loc) => (loc ? { location: toGeoPoint(loc), ...(loc.label ? { locationLabel: loc.label } : {}) } : {});
/** Great-circle distance in km (haversine, mean Earth radius 6371 km). */
function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

const BCRYPT_ROUNDS = 12;
const hashPassword = (password) => bcrypt.hash(password, BCRYPT_ROUNDS);
const verifyPassword = (password, hash) => (hash ? bcrypt.compare(password, hash) : Promise.resolve(false));

const otpHash = (phone, code, challengeId) => hmac(env.otpHashSecret, `${phone}:${challengeId}:${code}`);

function otpStatus$1() {
  const provider = getOtpProvider();
  return { available: !!provider, provider: provider?.name ?? null, testMode: provider?.name === 'test' };
}

async function requestOtp$1(phone, ip) {
  const provider = getOtpProvider();
  if (!provider) throw unavailable('SMS sign-in is not configured on this server yet. Please contact your administrator.', 'OTP_UNAVAILABLE');

  const latest = await OTPChallenge.findOne({ phone }).sort({ createdAt: -1 });
  if (latest?.resendAvailableAt && latest.resendAvailableAt > new Date()) {
    const wait = Math.ceil((latest.resendAvailableAt - Date.now()) / 1000);
    throw tooMany(`Please wait ${wait}s before requesting another code.`, wait);
  }
  const hourAgo = new Date(Date.now() - 3600_000);
  const recent = await OTPChallenge.countDocuments({ phone, createdAt: { $gte: hourAgo } });
  if (recent >= 6) throw tooMany('Too many verification codes requested. Try again in an hour.', 3600);

  // Invalidate earlier unconsumed challenges for this phone.
  await OTPChallenge.updateMany({ phone, consumedAt: null }, { consumedAt: new Date() });

  const code = provider.generate ? provider.generate() : randomCode(6);
  const challenge = new OTPChallenge({
    phone,
    provider: provider.name,
    codeHash: 'pending',
    maxAttempts: env.OTP_MAX_ATTEMPTS,
    expiresAt: new Date(Date.now() + env.OTP_TTL_SECONDS * 1000),
    resendAvailableAt: new Date(Date.now() + env.OTP_RESEND_COOLDOWN_SECONDS * 1000),
    ip,
  });
  challenge.codeHash = otpHash(phone, code, challenge._id);
  await challenge.save();
  try {
    await provider.send(phone, code);
  } catch (err) {
    await OTPChallenge.deleteOne({ _id: challenge._id });
    throw err;
  }
  return {
    challengeId: challenge._id,
    expiresInSeconds: env.OTP_TTL_SECONDS,
    resendInSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
    // Only signals that this is a non-production test environment; the code itself is never returned.
    testMode: provider.name === 'test',
  };
}

async function verifyOtp$1(phone, challengeId, code) {
  const challenge = await OTPChallenge.findOne({ _id: challengeId, phone }).select('+codeHash');
  if (!challenge || challenge.consumedAt) throw new AppError(400, 'OTP_INVALID', 'This code is no longer valid. Request a new one.');
  if (challenge.expiresAt < new Date()) throw new AppError(400, 'OTP_EXPIRED', 'This code has expired. Request a new one.');
  if (challenge.attempts >= challenge.maxAttempts) throw new AppError(429, 'OTP_LOCKED', 'Too many incorrect attempts. Request a new code.');

  const ok = safeEqual(challenge.codeHash, otpHash(phone, code, challenge._id));
  if (!ok) {
    challenge.attempts += 1;
    if (challenge.attempts >= challenge.maxAttempts) challenge.consumedAt = new Date();
    await challenge.save();
    const left = Math.max(0, challenge.maxAttempts - challenge.attempts);
    throw new AppError(400, 'OTP_INCORRECT', left ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many incorrect attempts. Request a new code.');
  }
  // Atomic consume prevents a code being used twice under concurrency.
  const consumed = await OTPChallenge.findOneAndUpdate({ _id: challenge._id, consumedAt: null }, { consumedAt: new Date() });
  if (!consumed) throw new AppError(400, 'OTP_INVALID', 'This code is no longer valid. Request a new one.');

  let user = await User.findOne({ phone });
  let isNew = false;
  if (!user) {
    user = await User.create({ phone, phoneVerifiedAt: new Date() });
    isNew = true;
  } else if (!user.phoneVerifiedAt) {
    user.phoneVerifiedAt = new Date();
    await user.save();
  }
  if (user.status === 'disabled') throw unauthorized('This account has been disabled. Contact support.', 'ACCOUNT_DISABLED');
  return { user, isNew };
}

function signAccessToken(user, session) {
  return jwt.sign({ sub: String(user._id), sid: String(session._id), typ: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL,
    issuer: 'addaapp',
    audience: session.client,
  });
}

async function createSession(user, client, { ip, userAgent, deviceName } = {}) {
  const refreshToken = randomToken(48);
  const days = client === 'mobile' || client === 'gate' ? env.REFRESH_TOKEN_DAYS_MOBILE : env.REFRESH_TOKEN_DAYS_PANEL;
  const session = await UserSession.create({
    user: user._id,
    client,
    refreshTokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + days * 86400_000),
    ip,
    userAgent: userAgent?.slice(0, 300),
    deviceName,
    lastUsedAt: new Date(),
  });
  user.lastLoginAt = new Date();
  await user.save();
  return { accessToken: signAccessToken(user, session), refreshToken, sessionId: session._id, expiresAt: session.expiresAt };
}

/** Rotate a refresh token. Presenting an already-rotated token revokes the session (token theft signal). */
async function rotateRefreshToken(refreshToken) {
  const hash = sha256(refreshToken);
  const session = await UserSession.findOne({ refreshTokenHash: hash });
  if (!session) {
    const reused = await UserSession.findOne({ previousTokenHash: hash, revokedAt: null });
    if (reused) {
      reused.revokedAt = new Date();
      reused.revokedReason = 'refresh_token_reuse';
      await reused.save();
    }
    throw unauthorized('Session expired. Please sign in again.', 'SESSION_INVALID');
  }
  if (session.revokedAt || session.expiresAt < new Date()) throw unauthorized('Session expired. Please sign in again.', 'SESSION_INVALID');
  const user = await User.findById(session.user);
  if (!user || user.status === 'disabled') throw unauthorized('This account has been disabled.', 'ACCOUNT_DISABLED');

  const next = randomToken(48);
  const updated = await UserSession.findOneAndUpdate(
    { _id: session._id, refreshTokenHash: hash, revokedAt: null },
    { refreshTokenHash: sha256(next), previousTokenHash: hash, lastUsedAt: new Date() },
    { returnDocument: 'after' },
  );
  if (!updated) throw unauthorized('Session expired. Please sign in again.', 'SESSION_INVALID');
  return { accessToken: signAccessToken(user, updated), refreshToken: next, sessionId: updated._id, expiresAt: updated.expiresAt, user };
}

async function revokeSession(sessionId, reason = 'logout') {
  await UserSession.updateOne({ _id: sessionId, revokedAt: null }, { revokedAt: new Date(), revokedReason: reason });
}

async function revokeAllSessions(userId, reason) {
  await UserSession.updateMany({ user: userId, revokedAt: null }, { revokedAt: new Date(), revokedReason: reason });
}

const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 10);
const LOCK_THRESHOLD = 5;
const LOCK_MINUTES = 15;

async function adminPasswordLogin(email, password) {
  return passwordLogin({ email: email.toLowerCase() }, password, 'Incorrect email or password.');
}

function assertResidentPasswordLogin() {
  if (!env.RESIDENT_PASSWORD_LOGIN) throw unavailable('Password sign-in is turned off on this server.', 'PASSWORD_LOGIN_DISABLED');
}

/** Interim resident registration (phone + password). Never takes over an existing account. */
async function registerResidentWithPassword(phone, email, name, password, accountType = 'member', shop = {}) {
  assertResidentPasswordLogin();
  validatePasswordStrength(password);
  if (await User.exists({ phone })) throw conflict('An account with this mobile number already exists. Sign in instead.', 'ACCOUNT_EXISTS');
  if (await User.exists({ email })) throw conflict('An account with this email already exists. Sign in instead.', 'EMAIL_EXISTS');
  const user = await User.create({ phone, email, name, accountType, passwordHash: await hashPassword(password) });
  // Vendors may give their shop name and location at sign-up (both optional; editable later in Shop settings).
  if (accountType === 'vendor') await VendorProfile.create({ user: user._id, businessName: shop.shopName || name, ...(shop.shopName ? { shopName: shop.shopName } : {}), ...locationFields(shop.location) });
  return user;
}

async function residentPasswordLogin({ email, phone }, password) {
  assertResidentPasswordLogin();
  if (email) return passwordLogin({ email }, password, 'Incorrect email or password.');
  return passwordLogin({ phone }, password, 'Incorrect mobile number or password.');
}

/** Shared password check with timing equalisation and lockout after repeated failures. */
async function passwordLogin(filter, password, failMessage) {
  const user = await User.findOne(filter).select('+passwordHash');
  const generic = unauthorized(failMessage, 'INVALID_CREDENTIALS');
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH); // equalize timing so unknown emails are not detectable
    throw generic;
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again after ${user.lockedUntil.toISOString()}.`);
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    user.failedLoginCount = (user.failedLoginCount || 0) + 1;
    if (user.failedLoginCount >= LOCK_THRESHOLD) {
      user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
      user.failedLoginCount = 0;
    }
    await user.save();
    throw generic;
  }
  if (user.status === 'disabled') throw unauthorized('This account has been disabled.', 'ACCOUNT_DISABLED');
  if (user.status === 'pending_setup') throw unauthorized('Finish setting up your password using the activation link.', 'SETUP_REQUIRED');
  user.failedLoginCount = 0;
  user.lockedUntil = undefined;
  await user.save();
  return user;
}

/** Issue a single-use password setup/reset token. Returns the raw token exactly once. */
async function issuePasswordSetupToken(user, hours = 72) {
  const token = randomToken(32);
  await User.updateOne({ _id: user._id }, { passwordSetupTokenHash: sha256(token), passwordSetupExpiresAt: new Date(Date.now() + hours * 3600_000) });
  return token;
}

function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 10) throw badRequest('Password must be at least 10 characters.');
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) throw badRequest('Password must contain letters and numbers.');
}

async function completePasswordSetup$1(token, password) {
  validatePasswordStrength(password);
  const user = await User.findOne({ passwordSetupTokenHash: sha256(token) }).select('+passwordSetupExpiresAt +passwordSetupTokenHash');
  if (!user || !user.passwordSetupExpiresAt || user.passwordSetupExpiresAt < new Date()) {
    throw new AppError(400, 'TOKEN_INVALID', 'This link is invalid or has expired. Ask your administrator for a new one.');
  }
  user.passwordHash = await hashPassword(password);
  user.passwordSetupTokenHash = undefined;
  user.passwordSetupExpiresAt = undefined;
  if (user.status === 'pending_setup') user.status = 'active';
  user.failedLoginCount = 0;
  user.lockedUntil = undefined;
  await user.save();
  await revokeAllSessions(user._id, 'password_changed');
  return user;
}

const auditHash = (entry) =>
  sha256(JSON.stringify([String(entry.actor || ''), entry.action, String(entry.society || ''), entry.targetType || '', String(entry.targetId || ''), entry.summary || '', JSON.stringify(entry.changes ?? null), new Date(entry.createdAt).toISOString()]));

/**
 * Record a privileged action. Called with the request (for actor/ip) and the action details.
 * Failure to audit a privileged change is surfaced, never swallowed.
 */
async function audit(req, { action, society, targetType, targetId, summary, changes }, session) {
  const createdAt = new Date();
  const entry = {
    actor: req?.user?._id,
    actorRole: req?.actorRole || req?.user?.platformRole,
    society: society ?? req?.societyId,
    action,
    targetType,
    targetId: targetId ? String(targetId) : undefined,
    summary: summary && String(summary).length > 500 ? `${String(summary).slice(0, 497)}…` : summary, // schema max 500 — never fail the action over a long summary
    changes,
    ip: req?.ip,
    createdAt,
  };
  entry.hash = auditHash(entry);
  try {
    const [doc] = await AuditLog.create([entry], { session });
    return doc;
  } catch (err) {
    logger.error({ action, err: err.message }, 'Audit log write failed');
    throw err;
  }
}

/** Atomic per-scope sequence numbers (receipts, invoices, complaint tickets). */
async function nextSequence(key, session) {
  const doc = await Counter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return doc.seq;
}

let transport = null;
const mailConfigured = () => !!env.mailProvider || env.MAIL_TEST_OUTBOX;
/** MAIL_TEST_OUTBOX (local tests only): the last 200 messages, newest last. */
const mailOutbox = [];

function getTransport() {
  if (!(env.SMTP_HOST && env.MAIL_FROM)) return null;
  if (!transport) {
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT || 587,
      secure: (env.SMTP_PORT || 587) === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

/** Resend HTTP API: true only when Resend accepted the message (2xx with an id). */
async function sendViaResend({ to, subject, text }) {
  const base = !env.isProd && env.RESEND_API_BASE ? env.RESEND_API_BASE.replace(/\/$/, '') : 'https://api.resend.com';
  const r = await fetch(`${base}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.mailFrom, to: [to], subject, text }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.id) throw new Error(`Resend ${r.status}: ${j?.message || j?.name || 'rejected'}`);
  return true;
}

/** Returns true only if Resend / the SMTP server accepted the message. Never pretends delivery happened. */
async function sendMail({ to, subject, text }) {
  if (env.MAIL_TEST_OUTBOX && !env.isProd) {
    mailOutbox.push({ to: String(to).toLowerCase(), subject, text, at: new Date() });
    if (mailOutbox.length > 200) mailOutbox.shift();
    return true;
  }
  if (env.isTest) return false;
  if (env.mailProvider === 'resend') {
    try {
      return await sendViaResend({ to, subject, text });
    } catch (err) {
      logger.warn({ err: err.message }, 'Email delivery failed');
      return false;
    }
  }
  const t = getTransport();
  if (!t) return false;
  try {
    await t.sendMail({ from: env.MAIL_FROM, to, subject, text });
    return true;
  } catch (err) {
    logger.warn({ err: err.message }, 'Email delivery failed');
    return false;
  }
}

const setupLink = (token) => `${env.PANEL_BASE_URL.replace(/\/$/, '')}/set-password?token=${encodeURIComponent(token)}`;

const ROOT = path.resolve(env.STORAGE_LOCAL_DIR);
const SIGNING_SECRET = env.STORAGE_SECRET || env.JWT_ACCESS_SECRET;

/** Allowed types are verified by magic bytes, not by the client-supplied MIME type. */
const SIGNATURES = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  // Videos (app banners only): MP4 ("ftyp" box with a video brand — not HEIC/AVIF images, which share the box) and WebM.
  { mime: 'video/mp4', ext: 'mp4', video: true, test: (b) => b.length > 12 && b.subarray(4, 8).toString() === 'ftyp' && /^(isom|iso2|iso4|iso5|iso6|mp41|mp42|avc1|dash|M4V |MSNV|3gp4|3gp5)$/.test(b.subarray(8, 12).toString('latin1')) },
  { mime: 'video/webm', ext: 'webm', video: true, test: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
];
const BANNER_VIDEO_MAX_MB = 30;
const BANNER_IMAGE_MAX_MB = 5;
/** Banner uploads only: room for a short video. Every other upload keeps MAX_UPLOAD_MB. */
const bannerUploadMiddleware = multer({ storage: multer.memoryStorage(), limits: { fileSize: Math.max(env.MAX_UPLOAD_MB, BANNER_VIDEO_MAX_MB) * 1024 * 1024, files: 1 } }).single('file');

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
}).single('file');

const PURPOSE_VISIBILITY = {
  property: 'public',
  marketplace: 'public',
  service: 'public',
  post: 'society',
  announcement: 'society',
  complaint: 'private',
  expense: 'private',
  registration: 'private',
  avatar: 'public',
  kyc: 'private',
  vendor_logo: 'public',
  society_logo: 'public',
  banner: 'public',
};

async function storeUpload(file, { owner, society, purpose }) {
  if (!file?.buffer?.length) throw badRequest('No file uploaded (field name must be "file")');
  const sig = SIGNATURES.find((s) => s.test(file.buffer));
  if (!sig) throw badRequest('Unsupported file type. Upload JPG, PNG, WEBP or PDF.');
  if (sig.video && purpose !== 'banner') throw badRequest('Unsupported file type. Upload JPG, PNG, WEBP or PDF.');
  if (sig.mime === 'application/pdf' && ['property', 'marketplace', 'service', 'post', 'avatar', 'vendor_logo', 'society_logo', 'banner'].includes(purpose)) throw badRequest('Only images are allowed here');
  const storageKey = `${new Date().toISOString().slice(0, 7)}/${randomToken(18)}.${sig.ext}`;
  const full = path.join(ROOT, storageKey);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, file.buffer, { flag: 'wx' });
  return UploadedMedia.create({
    owner,
    society,
    purpose,
    visibility: PURPOSE_VISIBILITY[purpose] || 'private',
    storageKey,
    mimeType: sig.mime,
    size: file.size,
    originalName: path.basename(file.originalname || 'upload').slice(0, 200),
  });
}

const resolveStoragePath = (storageKey) => {
  const full = path.resolve(ROOT, storageKey);
  if (!full.startsWith(ROOT + path.sep)) throw badRequest('Invalid storage key');
  return full;
};

/**
 * Media URLs. Public media are served directly; non-public media get a short-lived HMAC-signed URL that is
 * only ever issued by endpoints that have already authorized access to the parent record.
 */
function mediaUrl(media, ttlSeconds = 6 * 3600) {
  if (!media?._id) return null;
  const base = `${env.PUBLIC_API_BASE_URL.replace(/\/$/, '')}/media/${media._id}`;
  if (media.visibility === 'public') return base;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${base}?exp=${exp}&sig=${hmac(SIGNING_SECRET, `${media._id}:${exp}`)}`;
}

function verifyMediaSignature(id, exp, sig) {
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, hmac(SIGNING_SECRET, `${id}:${exp}`));
}

const presentMedia = (list = []) =>
  list.filter((m) => m && m._id).map((m) => ({ _id: m._id, url: mediaUrl(m), mimeType: m.mimeType, originalName: m.originalName, size: m.size }));

/** Ensure media ids referenced by a record were uploaded by the caller for the right purpose. */
async function claimMedia(ids = [], { owner, purpose, max = 6 }) {
  if (!ids?.length) return [];
  if (ids.length > max) throw badRequest(`At most ${max} attachments are allowed`);
  const media = await UploadedMedia.find({ _id: { $in: ids }, owner, purpose }).select('_id').lean();
  if (media.length !== new Set(ids.map(String)).size) throw badRequest('One or more attachments are invalid');
  return media.map((m) => m._id);
}

const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') });

async function profilePayload(user) {
  const [memberships, staff] = await Promise.all([
    SocietyMembership.find({ user: user._id, status: { $in: ['pending', 'approved', 'rejected', 'suspended'] } })
      .sort({ updatedAt: -1 })
      .limit(10)
      .populate({ path: 'society', select: 'name code city area status logo', populate: { path: 'logo' } })
      .populate('building', 'name')
      .populate('flat', 'number floor')
      .lean(),
    // Gateman records are app-only (gate sign-in) and are never panel roles.
    SocietyStaff.find({ user: user._id, status: 'active', role: { $ne: 'gateman' } }).populate({ path: 'society', select: 'name code city status logo', populate: { path: 'logo' } }).lean(),
  ]);
  const u = user.toJSON ? user.toJSON() : user;
  const accountType = u.accountType || 'member';
  const vendor = accountType === 'vendor' ? await VendorProfile.findOne({ user: u._id }).select('businessName shopName kycStatus kycNote submittedAt reviewedAt').lean() : null;
  const shop = accountType === 'delivery' && u.delivery?.vendor ? await VendorProfile.findOne({ user: u.delivery.vendor }).select('businessName shopName').lean() : null;
  return {
    user: { _id: u._id, name: u.name, phone: u.phone, email: u.email, city: u.city, platformRole: u.platformRole, ...(u.platformRole === 'sub_admin' ? { platformPermissions: normalizePlatformPermissions(u.platformPermissions) } : {}), accountType, status: u.status, settings: u.settings, createdAt: u.createdAt },
    vendor: accountType === 'vendor' ? { businessName: vendor?.businessName || null, shopName: vendor?.shopName || null, kycStatus: vendor?.kycStatus || 'not_submitted', kycNote: vendor?.kycNote || null, submittedAt: vendor?.submittedAt || null, reviewedAt: vendor?.reviewedAt || null, kycAvailable: !!env.kycKey } : null,
    delivery: accountType === 'delivery' ? { vendor: { _id: u.delivery?.vendor || null, shopName: shop?.shopName || shop?.businessName || null }, feePaise: u.delivery?.feePaise ?? 0 } : null,
    needsProfile: !u.name,
    // Member wallet (skills/member-wallet). bonusToShow: the "you got ₹50" popup, until the member closes it.
    wallet: accountType === 'member' ? { balancePaise: u.walletPaise || 0, bonusToShow: u.joiningBonus?.creditedAt && !u.joiningBonus.seenAt ? { amountPaise: u.joiningBonus.amountPaise || JOINING_BONUS_PAISE } : null } : null,
    memberships: memberships.map((m) => ({ _id: m._id, status: m.status, residentType: m.residentType, decisionReason: m.decisionReason, society: m.society ? { ...m.society, logo: undefined, logoUrl: mediaUrl(m.society.logo) } : m.society, building: m.building, flat: m.flat, createdAt: m.createdAt, decidedAt: m.decidedAt })),
    staffRoles: staff.map((s) => ({ _id: s._id, role: s.role, title: s.title, society: s.society ? { ...s.society, logo: undefined, logoUrl: mediaUrl(s.society.logo) } : s.society })),
  };
}

const otpStatus = (_req, res) => res.json(otpStatus$1());

async function requestOtp(req, res) {
  res.json(await requestOtp$1(req.valid.body.phone, req.ip));
}

async function verifyOtp(req, res) {
  const { phone, challengeId, code, deviceName } = req.valid.body;
  const { user, isNew } = await verifyOtp$1(phone, challengeId, code);
  const tokens = await createSession(user, 'mobile', { ...meta(req), deviceName });
  res.json({ ...tokens, isNewUser: isNew, ...(await profilePayload(user)) });
}

async function refresh$1(req, res) {
  const { user, ...tokens } = await rotateRefreshToken(req.valid.body.refreshToken);
  res.json(tokens);
}

async function logout(req, res) {
  await revokeSession(req.session._id, 'logout');
  await PushToken.deleteMany({ session: req.session._id });
  res.json({ ok: true });
}

async function logoutAll(req, res) {
  await revokeAllSessions(req.user._id, 'logout_all');
  res.json({ ok: true });
}

/** Interim resident sign-up / sign-in without SMS (enabled by RESIDENT_PASSWORD_LOGIN). Members and vendors both use the app. */
async function residentRegister(req, res) {
  const { phone, email: mail, name, password, accountType, deviceName, shopName, location } = req.valid.body;
  if (accountType !== 'vendor' && (shopName || location)) throw badRequest('Shop name and location are for vendor accounts only.');
  const user = await registerResidentWithPassword(phone, mail, name, password, accountType, { shopName, location });
  const tokens = await createSession(user, 'mobile', { ...meta(req), deviceName });
  res.status(201).json({ ...tokens, isNewUser: true, ...(await profilePayload(user)) });
}

const ACCOUNT_TYPE_LABEL = { member: 'a member', vendor: 'a vendor', delivery: 'a delivery partner' };
const ACCOUNT_TYPE_CHOICE = { member: 'Member', vendor: 'Vendor', delivery: 'Delivery partner' };

/** Who may get a member / vendor / delivery app session. Run at the password step AND again when the email code is checked. */
async function assertAppAccount(user, { accountType, by = 'email' } = {}) {
  // Email is shared with the panels: Master Admin accounts and gate staff never get a member / vendor app session.
  if (user.platformRole && user.platformRole !== 'user') throw forbidden('This is a NIVASA admin account. Sign in to Master Admin instead.', 'NOT_RESIDENT_ACCOUNT');
  if (!user.phone && (await SocietyStaff.exists({ user: user._id, role: 'gateman' }))) throw forbidden('This is a gate staff account. Choose "Gate staff" to sign in.', 'NOT_RESIDENT_ACCOUNT');
  if (user.status !== 'active') throw unauthorized('This account has been disabled.', 'ACCOUNT_DISABLED');
  const actual = user.accountType || 'member';
  // Member / Vendor / Delivery switch on the sign-in screen: the wrong choice is refused with a clear message.
  if (accountType && accountType !== actual) {
    throw new AppError(403, 'ACCOUNT_TYPE_MISMATCH', `This ${by} belongs to ${ACCOUNT_TYPE_LABEL[actual]} account. Choose "${ACCOUNT_TYPE_CHOICE[actual]}" to sign in.`);
  }
  if (actual === 'delivery') {
    const vendor = user.delivery?.vendor ? await User.findOne({ _id: user.delivery.vendor, accountType: 'vendor', status: 'active' }).select('_id').lean() : null;
    if (!vendor) throw forbidden('The shop you deliver for is no longer active on NIVASA.', 'ACCOUNT_DISABLED');
  }
}

async function residentLogin(req, res) {
  const { email: mail, phone, password, deviceName, accountType } = req.valid.body;
  const user = await residentPasswordLogin({ email: mail, phone }, password);
  await assertAppAccount(user, { accountType, by: mail ? 'email' : 'mobile number' });
  // Email code after the password (skills/email-otp-auth). Old app builds (mobile sign-in) can't show the code step.
  if (env.loginEmailOtp && !mail) throw new AppError(426, 'UPDATE_REQUIRED', 'Update the NIVASA app to sign in — sign-in now uses your email and a code.');
  const otp = await maybeLoginOtp(req, user, 'mobile', deviceName);
  if (otp) return res.status(202).json(otp);
  const tokens = await createSession(user, 'mobile', { ...meta(req), deviceName });
  res.json({ ...tokens, isNewUser: false, ...(await profilePayload(user)) });
}

const gatePayload = (society, staff) => ({ society: { _id: society._id, name: society.name, code: society.code, city: society.city || null, logoUrl: mediaUrl(society.logo) }, staffId: staff._id });

/** Gate staff sign in only in the app (session client "gate"); they never get a panel or member session. */
async function gateStaffOf(user) {
  const staff = await SocietyStaff.findOne({ user: user._id, role: 'gateman' }).sort({ status: 1 }).lean();
  if (!staff) throw forbidden('This is not a gate staff account. Members sign in with their email; society staff use SocialPanel.', 'NOT_GATEMAN');
  if (staff.status !== 'active') throw forbidden('This gate account has been disabled by the society.', 'ACCOUNT_DISABLED');
  const society = await Society.findById(staff.society).populate('logo').lean();
  if (!society || society.status !== 'active') throw forbidden('This society is currently suspended.', 'SOCIETY_SUSPENDED');
  return { staff, society };
}

async function gateLogin(req, res) {
  const user = await adminPasswordLogin(req.valid.body.email, req.valid.body.password);
  await gateStaffOf(user);
  const otp = await maybeLoginOtp(req, user, 'gate', req.valid.body.deviceName);
  if (otp) return res.status(202).json(otp);
  return finishGateLogin(req, res, user, req.valid.body.deviceName);
}

/** Creates the gate session (after the password, or after the email code). Staff + society are checked again. */
async function finishGateLogin(req, res, user, deviceName) {
  const { staff, society } = await gateStaffOf(user);
  const tokens = await createSession(user, 'gate', { ...meta(req), deviceName });
  req.user = user;
  req.actorRole = 'society_gateman';
  await audit(req, { action: 'auth.gate_login', society: society._id, targetType: 'User', targetId: user._id });
  res.json({ ...tokens, user: { _id: user._id, name: user.name, email: user.email }, gate: gatePayload(society, staff) });
}

/**
 * Partner (sub-admin) sign-in in the NIVASA app (skills/platform-subadmins → "Partner app"). Same email code step as
 * other app sign-ins; the session is a panel session, so every /platform route keeps its own permission guard and the
 * partner sees exactly what Master Admin would show them. The platform owner keeps using Master Admin.
 */
function assertPartner(user) {
  if (user.platformRole === 'sub_admin') return;
  throw forbidden(user.platformRole === 'super_admin' ? 'The platform owner signs in at the Master Admin panel.' : 'This is not a partner account. Members, vendors and delivery partners sign in on the main sign-in screen.', 'NOT_PARTNER');
}
async function partnerLogin(req, res) {
  const user = await adminPasswordLogin(req.valid.body.email, req.valid.body.password);
  assertPartner(user);
  const otp = await maybeLoginOtp(req, user, 'partner', req.valid.body.deviceName);
  if (otp) return res.status(202).json(otp);
  return finishPartnerLogin(req, res, user, req.valid.body.deviceName);
}
async function finishPartnerLogin(req, res, user, deviceName) {
  assertPartner(user);
  if (user.status && user.status !== 'active') throw forbidden('This account is disabled.', 'ACCOUNT_DISABLED');
  const tokens = await createSession(user, 'panel', { ...meta(req), deviceName });
  req.user = user;
  req.actorRole = 'sub_admin';
  await audit(req, { action: 'auth.partner_app_login', targetType: 'User', targetId: user._id });
  res.json({ ...tokens, ...(await profilePayload(user)) });
}

/** Panel sign-in (email + password): society staff use SocialPanel, the platform owner uses Master Admin. */
async function adminLogin$1(req, res) {
  const user = await adminPasswordLogin(req.valid.body.email, req.valid.body.password);
  // Gatemen are staff records too, but they sign in only in the app.
  const isStaff = await SocietyStaff.exists({ user: user._id, status: 'active', role: { $ne: 'gateman' } });
  if (!isPlatformAdmin(user) && !isStaff) {
    const gate = await SocietyStaff.exists({ user: user._id, role: 'gateman' });
    throw forbidden(gate ? 'Gate staff sign in on the NIVASA app ("Gate staff sign-in"), not on SocialPanel.' : 'This account has no management access.', 'NO_PANEL_ACCESS');
  }
  const tokens = await createSession(user, 'panel', meta(req));
  req.user = user;
  await audit(req, { action: 'auth.panel_login', targetType: 'User', targetId: user._id });
  res.json({ ...tokens, ...(await profilePayload(user)) });
}

/** Any signed-in user changes their own password (current password required). Other devices are signed out. */
async function changeOwnPassword(req, res) {
  const { currentPassword, newPassword } = req.valid.body;
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!(await verifyPassword(currentPassword, user.passwordHash))) throw new AppError(400, 'PASSWORD_INCORRECT', 'Your current password is not correct.');
  validatePasswordStrength(newPassword);
  if (await verifyPassword(newPassword, user.passwordHash)) throw badRequest('Choose a password different from your current one.');
  user.passwordHash = await hashPassword(newPassword);
  user.passwordChangedAt = new Date();
  await user.save();
  await UserSession.updateMany({ user: user._id, revokedAt: null, _id: { $ne: req.session._id } }, { revokedAt: new Date(), revokedReason: 'password_changed' });
  await audit(req, { action: 'auth.password_changed', targetType: 'User', targetId: user._id });
  res.json({ ok: true });
}

async function completePasswordSetup(req, res) {
  const user = await completePasswordSetup$1(req.valid.body.token, req.valid.body.password);
  req.user = user;
  await audit(req, { action: 'auth.password_set', targetType: 'User', targetId: user._id });
  res.json({ ok: true, email: user.email });
}

/** Always responds identically so the endpoint cannot be used to discover accounts. */
async function requestPasswordReset(req, res) {
  const generic = { ok: true, emailDelivery: mailConfigured(), message: mailConfigured() ? 'If the account exists, a reset link has been emailed.' : 'Email delivery is not configured. Ask your platform administrator to issue a reset link.' };
  const user = await User.findOne({ email: req.valid.body.email, status: { $ne: 'disabled' } });
  if (user && mailConfigured()) {
    const token = await issuePasswordSetupToken(user, 1);
    await sendMail({ to: user.email, subject: 'Reset your AddaApp password', text: `Use this link within 1 hour to set a new password:\n\n${setupLink(token)}\n\nIf you did not request this, ignore this email.` });
  }
  res.json(generic);
}

async function me(req, res) {
  res.json(await profilePayload(req.user));
}

async function updateMe$1(req, res) {
  const body = req.valid.body;
  if (body.email && body.email !== req.user.email) {
    const taken = await User.exists({ email: body.email, _id: { $ne: req.user._id } });
    if (taken) throw conflict('This email is already used by another account');
  }
  if (body.name !== undefined) req.user.name = body.name;
  if (body.email !== undefined && req.user.platformRole === 'user' && !(await SocietyStaff.exists({ user: req.user._id }))) req.user.email = body.email;
  if (body.city !== undefined) req.user.city = body.city;
  if (body.settings) req.user.settings = { ...req.user.settings?.toObject?.(), ...body.settings };
  await req.user.save();
  res.json(await profilePayload(req.user));
}

async function registerPushToken(req, res) {
  const { token, platform } = req.valid.body;
  await PushToken.findOneAndUpdate({ token }, { user: req.user._id, platform, session: req.session._id, lastSeenAt: new Date() }, { upsert: true });
  res.json({ ok: true });
}

async function removePushToken(req, res) {
  await PushToken.deleteOne({ token: req.valid.body.token, user: req.user._id });
  res.json({ ok: true });
}

const API = 'https://api.razorpay.com/v1';

const authHeader = () => `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.PAYMENT_SECRET_KEY}`).toString('base64')}`;

async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', json?.error?.description || 'Payment provider request failed');
  }
  return json;
}

const razorpay = {
  name: 'razorpay',
  publicKeyId: () => env.RAZORPAY_KEY_ID,

  /** transfers routes the amount to a society's Razorpay Route linked account when configured. */
  createOrder({ amountPaise, receipt, notes, linkedAccountId }) {
    const body = { amount: amountPaise, currency: 'INR', receipt, notes, payment_capture: 1 };
    if (linkedAccountId) body.transfers = [{ account: linkedAccountId, amount: amountPaise, currency: 'INR', on_hold: 0, notes }];
    return call('POST', '/orders', body);
  },
  fetchPayment: (paymentId) => call('GET', `/payments/${encodeURIComponent(paymentId)}`),
  refund: (paymentId, amountPaise, notes) => call('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, notes }),

  verifyCheckoutSignature(orderId, paymentId, signature) {
    if (!env.PAYMENT_SECRET_KEY || !signature) return false;
    return safeEqual(hmac(env.PAYMENT_SECRET_KEY, `${orderId}|${paymentId}`), signature);
  },
  /** Must be computed over the exact raw request body bytes. */
  verifyWebhookSignature(rawBody, signature) {
    if (!env.PAYMENT_WEBHOOK_SECRET || !signature || !rawBody) return false;
    return safeEqual(hmac(env.PAYMENT_WEBHOOK_SECRET, rawBody), signature);
  },
};


/**
 * Cashfree PG adapter (API 2025-01-01). Talks rupees with 2 decimals; everything else in the app is paise.
 * Secrets stay server-side. CASHFREE_API_BASE (tests only) points at a local fake gateway.
 */
const cfBase = () =>
  (!env.isProd && env.CASHFREE_API_BASE) || (env.CASHFREE_ENV === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');
const rupeesOf = (paise) => Number((paise / 100).toFixed(2));

async function cfCall(method, path, body, { idempotencyKey } = {}) {
  const form = body instanceof FormData;
  const headers = { 'x-client-id': env.CASHFREE_APP_ID, 'x-client-secret': env.CASHFREE_SECRET_KEY, 'x-api-version': '2025-01-01', Accept: 'application/json', ...(form ? {} : { 'Content-Type': 'application/json' }) };
  if (idempotencyKey) headers['x-idempotency-key'] = idempotencyKey;
  const res = await fetch(`${cfBase().replace(/\/$/, '')}${path}`, { method, headers, body: form ? body : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(form ? 30000 : 15000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new AppError(502, 'PAYMENT_PROVIDER_ERROR', json?.message ? `Cashfree: ${String(json.message).slice(0, 200)}` : 'Payment provider request failed');
    err.providerStatus = res.status;
    err.providerCode = json?.code;
    throw err;
  }
  return json;
}

const cashfree = {
  name: 'cashfree',
  publicKeyId: () => null,
  /** splits: [{ vendorId, amountPaise }] → Cashfree order_splits (Easy Split). */
  async createOrder({ orderId, amountPaise, customer, note, tags, splits, returnUrl, notifyUrl, expiresAt }) {
    const body = {
      order_id: orderId,
      order_amount: rupeesOf(amountPaise),
      order_currency: 'INR',
      customer_details: { customer_id: customer.id, customer_phone: customer.phone, ...(customer.name ? { customer_name: customer.name.slice(0, 100) } : {}), ...(customer.email ? { customer_email: customer.email } : {}) },
      order_meta: { return_url: returnUrl, notify_url: notifyUrl },
      ...(note ? { order_note: note.slice(0, 200) } : {}),
      ...(tags ? { order_tags: tags } : {}),
      ...(expiresAt ? { order_expiry_time: expiresAt.toISOString() } : {}),
    };
    if (splits?.length) body.order_splits = splits.map((s) => ({ vendor_id: s.vendorId, amount: rupeesOf(s.amountPaise) }));
    const o = await cfCall('POST', '/orders', body, { idempotencyKey: crypto.randomUUID() });
    return { id: o.order_id, amount: toPaise(o.order_amount), sessionId: o.payment_session_id, status: o.order_status };
  },
  getOrder: (orderId) => cfCall('GET', `/orders/${encodeURIComponent(orderId)}`),
  getOrderPayments: (orderId) => cfCall('GET', `/orders/${encodeURIComponent(orderId)}/payments`),
  refundOrder: ({ orderId, refundId, amountPaise, note, splits }) =>
    cfCall('POST', `/orders/${encodeURIComponent(orderId)}/refunds`, {
      refund_amount: rupeesOf(amountPaise),
      refund_id: refundId,
      ...(note ? { refund_note: note.replace(/[^A-Za-z0-9 .,_-]/g, '').slice(0, 100) || undefined } : {}),
      ...(splits?.length ? { refund_splits: splits.map((s) => ({ vendor_id: s.vendorId, amount: rupeesOf(s.amountPaise) })) } : {}),
    }),
  createVendor: (body) => cfCall('POST', '/easy-split/vendors', body),
  getVendor: (vendorId) => cfCall('GET', `/easy-split/vendors/${encodeURIComponent(vendorId)}`),
  updateVendor: (vendorId, body) => cfCall('PATCH', `/easy-split/vendors/${encodeURIComponent(vendorId)}`, body),
  /** One KYC file (max 2 MB) for an Easy Split vendor: multipart doc_type + doc_value + file. */
  uploadVendorDoc(vendorId, { docType, docValue, buffer, mimeType, fileName }) {
    const form = new FormData();
    form.append('doc_type', docType);
    form.append('doc_value', docValue);
    form.append('file', new Blob([buffer], { type: mimeType }), fileName);
    return cfCall('POST', `/easy-split/vendor-docs/${encodeURIComponent(vendorId)}`, form);
  },
  /** base64(HMAC-SHA256(timestamp + rawBody, client secret)) — over the exact raw bytes. */
  verifyWebhookSignature(rawBody, signature, timestamp) {
    if (!env.CASHFREE_SECRET_KEY || !signature || !timestamp || !rawBody) return false;
    const expected = crypto.createHmac('sha256', env.CASHFREE_SECRET_KEY).update(String(timestamp)).update(rawBody).digest('base64');
    return safeEqual(expected, signature);
  },
  verifyCheckoutSignature: () => false,
};

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

async function sendExpoPush(tokens, { title, body, data }) {
  if (!tokens.length || env.isTest) return 'skipped';
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${env.EXPO_ACCESS_TOKEN}`;
  const messages = tokens.map((t) => ({ to: t.token, title, body, data, sound: 'default', channelId: 'default' }));
  try {
    const res = await fetch(EXPO_PUSH_URL, { method: 'POST', headers, body: JSON.stringify(messages), signal: AbortSignal.timeout(10000) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Expo push request rejected');
      return 'failed';
    }
    const tickets = Array.isArray(json.data) ? json.data : [];
    const dead = tickets
      .map((ticket, i) => (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' ? tokens[i].token : null))
      .filter(Boolean);
    if (dead.length) await PushToken.deleteMany({ token: { $in: dead } });
    return tickets.some((t) => t.status === 'ok') ? 'sent' : 'failed';
  } catch (err) {
    logger.warn({ err: err.message }, 'Expo push delivery failed');
    return 'failed';
  }
}

/**
 * Create in-app notifications for users and attempt push delivery. In-app records are the source of truth;
 * push is best-effort and its outcome is stored on the notification.
 */
async function notifyUsers(userIds, { society, type, title, body, route, id }) {
  const unique = [...new Set(userIds.map(String))];
  if (!unique.length) return [];
  const docs = await Notification.insertMany(unique.map((user) => ({ user, society, type, title, body, data: { route, id: id ? String(id) : undefined } })));
  // Push delivery runs after the response path; failures are logged and recorded, not thrown.
  setImmediate(async () => {
    try {
      const optedIn = await User.find({ _id: { $in: unique }, 'settings.pushEnabled': { $ne: false }, status: 'active' }).select('_id').lean();
      const tokens = await PushToken.find({ user: { $in: optedIn.map((u) => u._id) } }).lean();
      const status = tokens.length ? await sendExpoPush(tokens, { title, body, data: { route, id: id ? String(id) : undefined } }) : 'no_tokens';
      await Notification.updateMany({ _id: { $in: docs.map((d) => d._id) } }, { pushStatus: status });
    } catch (err) {
      logger.warn({ err: err.message }, 'Push dispatch error');
    }
  });
  return docs;
}

async function notifySocietyResidents(societyId, payload) {
  const members = await SocietyMembership.find({ society: societyId, status: 'approved' }).select('user').lean();
  return notifyUsers(members.map((m) => m.user), { ...payload, society: societyId });
}

async function notifyFlatResidents(societyId, flatId, payload) {
  const members = await SocietyMembership.find({ society: societyId, flat: flatId, status: 'approved' }).select('user').lean();
  return notifyUsers(members.map((m) => m.user), { ...payload, society: societyId });
}

/**
 * Lines for one flat. Precedence: per-flat override > active charge heads > society default amount.
 * per_sqft charges store paise per square foot; the product is rounded to the nearest paisa once per line.
 */
function computeInvoiceLines(society, flat, charges) {
  if (Number.isInteger(flat.maintenanceAmountPaise) && flat.maintenanceAmountPaise > 0) {
    return [{ label: 'Monthly maintenance', amountPaise: flat.maintenanceAmountPaise, kind: 'charge' }];
  }
  const applicable = charges.filter((c) => c.active && (!c.flatCategory || c.flatCategory === flat.category));
  if (applicable.length) {
    return applicable
      .map((c) => ({
        label: c.name,
        amountPaise: c.calculation === 'per_sqft' ? Math.round(c.amountPaise * (flat.areaSqft || 0)) : c.amountPaise,
        kind: 'charge',
      }))
      .filter((l) => l.amountPaise > 0);
  }
  const def = society.billing?.defaultAmountPaise || 0;
  return def > 0 ? [{ label: 'Monthly maintenance', amountPaise: def, kind: 'charge' }] : [];
}

const sumLines = (lines) => lines.reduce((s, l) => s + l.amountPaise, 0);

function defaultDueDate(society, period) {
  const day = String(society.billing?.dueDayOfMonth || 10).padStart(2, '0');
  return istDate(`${period}-${day}`, '23:59');
}

/**
 * Generate one invoice per active flat for a billing period. Idempotent: the partial unique index
 * (society, flat, period, active) makes a second run (or a concurrent run) skip flats already billed.
 */
async function generateInvoices(societyId, period, { actorId, buildingId, dueDate } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw badRequest('Period must be YYYY-MM');
  const society = await Society.findById(societyId).lean();
  if (!society) throw notFound('Society');
  const flatFilter = { society: societyId, active: true };
  if (buildingId) flatFilter.building = buildingId;
  const [flats, charges, existing] = await Promise.all([
    Flat.find(flatFilter).lean(),
    MaintenanceCharge.find({ society: societyId, active: true }).lean(),
    MaintenanceInvoice.find({ society: societyId, period, active: true }).select('flat').lean(),
  ]);
  if (!flats.length) throw badRequest('Add buildings and flats before generating bills');
  const billed = new Set(existing.map((e) => String(e.flat)));
  const due = dueDate || defaultDueDate(society, period);
  const result = { period, created: 0, alreadyBilled: 0, zeroAmount: 0, invoices: [] };

  for (const flat of flats) {
    if (billed.has(String(flat._id))) {
      result.alreadyBilled += 1;
      continue;
    }
    const lines = computeInvoiceLines(society, flat, charges);
    const total = sumLines(lines);
    if (total <= 0) {
      result.zeroAmount += 1;
      continue;
    }
    const arrears = await MaintenanceInvoice.aggregate([
      { $match: { flat: flat._id, active: true, status: { $in: ['unpaid', 'partially_paid'] }, period: { $lt: period } } },
      { $group: { _id: null, due: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } } } },
    ]);
    const seq = await nextSequence(`invoice:${societyId}:${period}`);
    const invoiceNumber = `${society.billing?.invoicePrefix || 'INV'}/${period.replace('-', '')}/${String(seq).padStart(4, '0')}`;
    try {
      const invoice = await MaintenanceInvoice.create({
        society: societyId,
        flat: flat._id,
        building: flat.building,
        period,
        invoiceNumber,
        lines,
        totalPaise: total,
        arrearsAtIssuePaise: arrears[0]?.due || 0,
        dueDate: due,
        createdBy: actorId,
      });
      result.created += 1;
      result.invoices.push(invoice._id);
      notifyFlatResidents(societyId, flat._id, {
        type: 'bill',
        title: `${periodLabel(period)} maintenance bill`,
        body: `${formatINR(total)} is due by ${due.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}.`,
        route: 'Invoice',
        id: invoice._id,
      }).catch((err) => logger.warn({ err: err.message }, 'Bill notification failed'));
    } catch (err) {
      if (err.code === 11000) result.alreadyBilled += 1;
      else throw err;
    }
  }
  return result;
}

/** Apply received money to an invoice inside a transaction. Returns { applied, unapplied, invoice }. */
async function applyToInvoice(invoiceId, amountPaise, session) {
  const invoice = await MaintenanceInvoice.findById(invoiceId).session(session);
  if (!invoice) throw notFound('Invoice');
  if (invoice.status === 'cancelled') throw conflict('This invoice was cancelled', 'INVOICE_CANCELLED');
  const balance = invoice.totalPaise - invoice.paidPaise;
  const applied = Math.min(balance, amountPaise);
  invoice.paidPaise += applied;
  invoice.status = invoice.paidPaise >= invoice.totalPaise ? 'paid' : invoice.paidPaise > 0 ? 'partially_paid' : 'unpaid';
  if (invoice.status === 'paid') invoice.paidAt = new Date();
  await invoice.save({ session });
  return { applied, unapplied: amountPaise - applied, invoice };
}

async function unapplyFromInvoice(invoiceId, amountPaise, session) {
  const invoice = await MaintenanceInvoice.findById(invoiceId).session(session);
  if (!invoice) throw notFound('Invoice');
  invoice.paidPaise = Math.max(0, invoice.paidPaise - amountPaise);
  if (invoice.status !== 'cancelled') invoice.status = invoice.paidPaise >= invoice.totalPaise ? 'paid' : invoice.paidPaise > 0 ? 'partially_paid' : 'unpaid';
  if (invoice.status !== 'paid') invoice.paidAt = undefined;
  await invoice.save({ session });
  return invoice;
}

async function cancelInvoice(invoiceId, societyId, reason) {
  const invoice = await MaintenanceInvoice.findOne({ _id: invoiceId, society: societyId });
  if (!invoice) throw notFound('Invoice');
  if (invoice.status === 'cancelled') return invoice;
  if (invoice.paidPaise > 0) throw conflict('Invoices with recorded payments cannot be cancelled. Reverse the payment first.', 'INVOICE_HAS_PAYMENTS');
  invoice.status = 'cancelled';
  invoice.active = false;
  invoice.cancelledAt = new Date();
  invoice.cancelReason = reason;
  await invoice.save();
  return invoice;
}

/** Adds the configured late fee once to overdue invoices. Safe to run repeatedly. */
async function applyLateFees(societyId, now = new Date()) {
  const society = await Society.findById(societyId).lean();
  const fee = society?.billing?.lateFeePaise || 0;
  if (!fee) return 0;
  const overdue = await MaintenanceInvoice.find({ society: societyId, active: true, status: { $in: ['unpaid', 'partially_paid'] }, dueDate: { $lt: now }, lateFeeAppliedAt: null });
  let count = 0;
  for (const inv of overdue) {
    const res = await MaintenanceInvoice.updateOne(
      { _id: inv._id, lateFeeAppliedAt: null },
      { $push: { lines: { label: 'Late payment fee', amountPaise: fee, kind: 'late_fee' } }, $inc: { totalPaise: fee }, $set: { lateFeeAppliedAt: now } },
    );
    if (res.modifiedCount) {
      count += 1;
      // paid invoices never reach here; a partially paid one stays partially paid.
    }
  }
  return count;
}

async function flatOutstanding(flatId) {
  const rows = await MaintenanceInvoice.aggregate([
    { $match: { flat: new mongoose.Types.ObjectId(String(flatId)), active: true, status: { $in: ['unpaid', 'partially_paid'] } } },
    { $group: { _id: null, due: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } }, count: { $sum: 1 }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', new Date()] }, 1, 0] } } } },
  ]);
  return { outstandingPaise: rows[0]?.due || 0, openInvoices: rows[0]?.count || 0, overdueInvoices: rows[0]?.overdue || 0 };
}

/**
 * Post a ledger entry exactly once per business event. A repeated eventKey returns the original entry
 * instead of double-counting (webhook retries, job restarts, client double-submits).
 */
async function postLedgerEntry(entry, session) {
  if (!Number.isInteger(entry.amountPaise) || entry.amountPaise <= 0) throw badRequest('Ledger amount must be a positive integer (paise)');
  const existing = await FinancialLedgerEntry.findOne({ society: entry.society, eventKey: entry.eventKey }).session(session || null);
  if (existing) return existing;
  const [doc] = await FinancialLedgerEntry.create([{ date: new Date(), ...entry }], { session });
  return doc;
}

/** Reversal = equal and opposite entry referencing the original. History is never edited. */
async function reverseLedgerEntry(entryId, { memo, createdBy, eventKey }, session) {
  const original = await FinancialLedgerEntry.findById(entryId).session(session || null);
  if (!original) throw notFound('Ledger entry');
  if (original.entryType === 'reversal') throw badRequest('A reversal cannot itself be reversed; post an adjustment instead');
  const already = await FinancialLedgerEntry.findOne({ reverses: original._id }).session(session || null);
  if (already) return already;
  return postLedgerEntry(
    {
      society: original.society,
      direction: original.direction === 'credit' ? 'debit' : 'credit',
      amountPaise: original.amountPaise,
      account: original.account,
      category: original.category,
      entryType: 'reversal',
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      reverses: original._id,
      memo: memo || `Reversal of ${original.eventKey}`,
      createdBy,
      eventKey: eventKey || `reversal:${original._id}`,
    },
    session,
  );
}

/** Credits minus debits, split by account, for an optional date window. Pure integer arithmetic in paise. */
async function ledgerTotals(societyId, { from, to } = {}) {
  const match = { society: new mongoose.Types.ObjectId(String(societyId)) };
  if (from || to) match.date = { ...(from && { $gte: from }), ...(to && { $lt: to }) };
  const rows = await FinancialLedgerEntry.aggregate([
    { $match: match },
    { $group: { _id: { account: '$account', direction: '$direction', entryType: '$entryType' }, total: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
  ]);
  const out = { creditsPaise: 0, debitsPaise: 0, netPaise: 0, byAccount: {}, byType: {} };
  for (const r of rows) {
    const sign = r._id.direction === 'credit' ? 1 : -1;
    if (sign > 0) out.creditsPaise += r.total;
    else out.debitsPaise += r.total;
    out.byAccount[r._id.account] = (out.byAccount[r._id.account] || 0) + sign * r.total;
    out.byType[r._id.entryType] = (out.byType[r._id.entryType] || 0) + sign * r.total;
  }
  out.netPaise = out.creditsPaise - out.debitsPaise;
  return out;
}

async function balanceBefore(societyId, date) {
  const totals = await ledgerTotals(societyId, { to: date });
  return totals.netPaise;
}

const defaultProvider = env.PAYMENT_PROVIDER === 'cashfree' ? cashfree : razorpay;
let provider = defaultProvider;
let providerConfigured = () => env.paymentsConfigured;
/** Test seam: swap the gateway adapter (never used by application code). */
function __setPaymentProvider(mock, configured = true) {
  provider = mock || defaultProvider;
  providerConfigured = () => (mock ? configured : env.paymentsConfigured);
}

const canTransition = (from, to) => from === to || (PAYMENT_TRANSITIONS[from] || []).includes(to);

function financialYear(d = new Date()) {
  const ist = new Date(d.getTime() + 330 * 60000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

function paymentAvailability(society) {
  if (!providerConfigured()) return { available: false, reason: 'Online payments are not configured on this server yet.' };
  if (!society?.payments?.onlineEnabled) return { available: false, reason: 'Your society has not enabled online collection yet. Pay through the society office.' };
  return { available: true, provider: provider.name };
}

const transaction = (fn) => mongoose.connection.transaction(fn);

async function issueReceipt(payment, session) {
  if (payment.receipt) return Receipt.findById(payment.receipt).session(session);
  const fy = financialYear(payment.paidOn || new Date());
  const seq = await nextSequence(`receipt:${payment.society}:${fy}`, session);
  const payer = payment.payer ? await User.findById(payment.payer).select('name').session(session).lean() : null;
  // Office-recorded payments have no payer user: name the flat's approved residents instead.
  let issuedToName = payer?.name;
  if (!issuedToName) {
    const residents = await SocietyMembership.find({ flat: payment.flat, status: 'approved' }).populate('user', 'name').session(session).lean();
    issuedToName = residents.map((m) => m.user?.name).filter(Boolean).join(', ') || undefined;
  }
  const [receipt] = await Receipt.create(
    [
      {
        society: payment.society,
        receiptNumber: `RCPT/${fy}/${String(seq).padStart(6, '0')}`,
        payment: payment._id,
        invoice: payment.invoice,
        flat: payment.flat,
        issuedTo: payment.payer,
        issuedToName,
        amountPaise: payment.amountPaise,
        method: payment.channel === 'online' ? payment.providerMethod || 'online' : payment.method,
        issuedAt: payment.paidOn || new Date(),
      },
    ],
    { session },
  );
  payment.receipt = receipt._id;
  return receipt;
}

/** Resident starts an online payment. Amount is always the server-computed invoice balance. */
async function initiateOnlinePayment({ user, membership, invoiceId }) {
  const invoice = await MaintenanceInvoice.findOne({ _id: invoiceId, society: membership.society._id || membership.society, flat: membership.flat });
  if (!invoice) throw notFound('Invoice');
  if (invoice.status === 'cancelled') throw conflict('This invoice was cancelled', 'INVOICE_CANCELLED');
  const balance = invoice.totalPaise - invoice.paidPaise;
  if (balance <= 0) throw conflict('This invoice is already paid', 'INVOICE_PAID');
  const society = await Society.findById(invoice.society).lean();
  const availability = paymentAvailability(society);
  if (!availability.available) throw unavailable(availability.reason, 'PAYMENTS_UNAVAILABLE');

  // Reuse a recent open order for the same user/invoice/amount to avoid duplicate orders on retries.
  const recent = await Payment.findOne({ invoice: invoice._id, payer: user._id, status: 'created', amountPaise: balance, createdAt: { $gt: new Date(Date.now() - 20 * 60000) } });
  if (provider.name === 'cashfree') {
    // Hosted Cashfree checkout (skills/cashfree-payments); "paid" is decided by syncGatewayOrder.
    let go = recent ? await GatewayOrder.findOne({ orderId: recent.providerOrderId, status: 'created', expiresAt: { $gt: new Date(Date.now() + 5 * 60000) } }) : null;
    let payment = go ? recent : null;
    if (!go) {
      const orderId = newGatewayOrderId('invoice');
      payment = new Payment({ society: invoice.society, invoice: invoice._id, flat: invoice.flat, payer: user._id, amountPaise: balance, channel: 'online', method: 'gateway', provider: 'cashfree', providerOrderId: orderId, status: 'created', statusHistory: [{ status: 'created', source: 'initiate' }] });
      go = await startGatewayCheckout({ kind: 'invoice', ref: payment._id, society: invoice.society, user, amountPaise: balance, splits: societySplits(society, balance), note: `Maintenance ${invoice.invoiceNumber}`, orderId, reuse: false });
      await payment.save();
    }
    return { paymentId: payment._id, provider: 'cashfree', ...presentCheckout(go), currency: 'INR', invoiceNumber: invoice.invoiceNumber, societyName: society.name };
  }
  let payment = recent;
  if (!payment) {
    const order = await provider.createOrder({
      amountPaise: balance,
      receipt: invoice.invoiceNumber.slice(0, 40),
      notes: { invoiceId: String(invoice._id), societyId: String(invoice.society), flatId: String(invoice.flat) },
      linkedAccountId: society.payments?.settlementMode === 'razorpay_route' ? society.payments.linkedAccountId : undefined,
    });
    if (order.amount !== balance) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Gateway order amount mismatch');
    payment = await Payment.create({
      society: invoice.society,
      invoice: invoice._id,
      flat: invoice.flat,
      payer: user._id,
      amountPaise: balance,
      channel: 'online',
      method: 'gateway',
      provider: provider.name,
      providerOrderId: order.id,
      status: 'created',
      statusHistory: [{ status: 'created', source: 'initiate' }],
    });
  }
  return {
    paymentId: payment._id,
    provider: provider.name,
    keyId: provider.publicKeyId(),
    orderId: payment.providerOrderId,
    amountPaise: payment.amountPaise,
    currency: 'INR',
    invoiceNumber: invoice.invoiceNumber,
    societyName: society.name,
    prefill: { name: user.name || '', contact: user.phone ? `+91${user.phone}` : '' },
  };
}

/**
 * Transition a gateway payment to captured: applies to the invoice, issues a receipt and posts the
 * ledger credit in ONE transaction. Repeated calls (client callback + webhook + retries) are no-ops.
 */
async function markCaptured(paymentId, { providerPaymentId, providerMethod, source, amountPaise }) {
  let captured = false;
  const result = await transaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw notFound('Payment');
    if (['captured', 'refunded', 'partially_refunded', 'reversed'].includes(payment.status)) return payment;
    if (!canTransition(payment.status, 'captured')) throw conflict(`Payment cannot move from ${payment.status} to captured`);
    if (amountPaise !== undefined && amountPaise !== payment.amountPaise) {
      throw new AppError(409, 'AMOUNT_MISMATCH', 'Captured amount does not match the order amount');
    }
    const { applied, unapplied } = await applyToInvoice(payment.invoice, payment.amountPaise, session);
    payment.status = 'captured';
    payment.providerPaymentId = providerPaymentId || payment.providerPaymentId;
    payment.providerMethod = providerMethod || payment.providerMethod;
    payment.paidOn = new Date();
    payment.appliedPaise = applied;
    payment.unappliedPaise = unapplied;
    payment.statusHistory.push({ status: 'captured', source, note: unapplied ? `Excess ${unapplied} paise held for refund/adjustment` : undefined });
    await issueReceipt(payment, session);
    await payment.save({ session });
    await postLedgerEntry(
      {
        society: payment.society,
        direction: 'credit',
        amountPaise: payment.amountPaise,
        account: 'gateway',
        category: 'Maintenance collection',
        entryType: 'maintenance_collection',
        sourceType: 'payment',
        sourceId: payment._id,
        memo: `Online payment ${payment.providerPaymentId || ''}`.trim(),
        eventKey: `payment:${payment._id}:capture`,
      },
      session,
    );
    captured = true;
    return payment;
  });
  if (captured) {
    notifyFlatResidents(result.society, result.flat, {
      type: 'payment',
      title: 'Payment received',
      body: `${formatINR(result.amountPaise)} received. Your receipt is ready.`,
      route: 'Receipt',
      id: result.receipt,
    }).catch(() => {});
  }
  return result;
}

async function markFailed(paymentId, { reason, source }) {
  const payment = await Payment.findById(paymentId);
  if (!payment || !canTransition(payment.status, 'failed') || payment.status === 'failed') return payment;
  const res = await Payment.findOneAndUpdate(
    { _id: payment._id, status: { $in: ['created', 'authorized'] } },
    { status: 'failed', failureReason: reason?.slice(0, 300), $push: { statusHistory: { status: 'failed', source, note: reason?.slice(0, 300) } } },
    { returnDocument: 'after' },
  );
  return res || payment;
}

/**
 * Checkout callback from the app. The signature proves the IDs came from the gateway, but the Paid state is
 * only set after the server independently fetches the payment from the provider and checks status + amount.
 */
async function confirmCheckout({ user, orderId, providerPaymentId, signature }) {
  const payment = await Payment.findOne({ providerOrderId: orderId });
  if (!payment) throw notFound('Payment');
  if (String(payment.payer) !== String(user._id)) throw forbidden('This payment belongs to another user');
  if (!provider.verifyCheckoutSignature(orderId, providerPaymentId, signature)) throw badRequest('Payment signature verification failed');
  const remote = await provider.fetchPayment(providerPaymentId);
  if (remote.order_id !== orderId) throw badRequest('Payment does not belong to this order');
  if (remote.status === 'captured') {
    return markCaptured(payment._id, { providerPaymentId, providerMethod: remote.method, source: 'checkout_verified', amountPaise: remote.amount });
  }
  if (remote.status === 'failed') return markFailed(payment._id, { reason: remote.error_description, source: 'checkout_verified' });
  if (remote.status === 'authorized' && payment.status === 'created') {
    payment.status = 'authorized';
    payment.providerPaymentId = providerPaymentId;
    payment.statusHistory.push({ status: 'authorized', source: 'checkout_verified' });
    await payment.save();
  }
  return payment;
}

/** Signed, idempotent webhook processing. Returns a short outcome string for logging/tests. */
async function handleWebhook(rawBody, signature, eventIdHeader) {
  if (!provider.verifyWebhookSignature(rawBody, signature)) throw badRequest('Invalid webhook signature');
  const payload = JSON.parse(rawBody.toString('utf8'));
  const eventId = eventIdHeader || sha256(rawBody);
  try {
    await PaymentWebhookEvent.create({ provider: provider.name, eventId, event: payload.event, payloadHash: sha256(rawBody) });
  } catch (err) {
    if (err.code === 11000) return 'duplicate';
    throw err;
  }
  let outcome = 'ignored';
  const entity = payload.payload?.payment?.entity;
  try {
    if ((payload.event === 'payment.captured' || payload.event === 'order.paid') && entity) {
      const payment = await Payment.findOne({ providerOrderId: entity.order_id });
      if (payment) {
        await markCaptured(payment._id, { providerPaymentId: entity.id, providerMethod: entity.method, source: 'webhook', amountPaise: entity.amount });
        outcome = 'captured';
      } else outcome = 'unknown_order';
    } else if (payload.event === 'payment.failed' && entity) {
      const payment = await Payment.findOne({ providerOrderId: entity.order_id });
      if (payment) {
        await markFailed(payment._id, { reason: entity.error_description, source: 'webhook' });
        outcome = 'failed';
      } else outcome = 'unknown_order';
    } else if (payload.event === 'refund.processed') {
      const refund = payload.payload?.refund?.entity;
      if (refund) outcome = await applyRefund(refund.payment_id, refund.amount, refund.id);
    }
    await PaymentWebhookEvent.updateOne({ provider: provider.name, eventId }, { processedAt: new Date(), outcome });
  } catch (err) {
    // Allow the provider to retry: remove the dedupe record when processing failed.
    await PaymentWebhookEvent.deleteOne({ provider: provider.name, eventId });
    throw err;
  }
  return outcome;
}

async function applyRefund(providerPaymentId, amountPaise, refundId) {
  return transaction(async (session) => {
    const payment = await Payment.findOne({ providerPaymentId }).session(session);
    if (!payment) return 'unknown_payment';
    const newRefunded = Math.min(payment.amountPaise, payment.refundedPaise + amountPaise);
    const delta = newRefunded - payment.refundedPaise;
    if (delta <= 0) return 'refund_noop';
    const target = newRefunded >= payment.amountPaise ? 'refunded' : 'partially_refunded';
    if (!canTransition(payment.status, target)) return 'refund_invalid_state';
    // Refunds first consume any unapplied excess, then reduce what was applied to the invoice.
    const fromExcess = Math.min(payment.unappliedPaise, delta);
    const fromApplied = delta - fromExcess;
    if (fromApplied > 0) await unapplyFromInvoice(payment.invoice, fromApplied, session);
    payment.unappliedPaise -= fromExcess;
    payment.appliedPaise -= fromApplied;
    payment.refundedPaise = newRefunded;
    payment.status = target;
    payment.statusHistory.push({ status: target, source: 'webhook', note: `Refund ${refundId}` });
    await payment.save({ session });
    await postLedgerEntry(
      { society: payment.society, direction: 'debit', amountPaise: delta, account: 'gateway', category: 'Maintenance refund', entryType: 'refund', sourceType: 'payment', sourceId: payment._id, memo: `Refund ${refundId}`, eventKey: `refund:${refundId}` },
      session,
    );
    return target;
  });
}

/** Society staff record cash/bank/cheque collections. Cannot exceed the outstanding balance. */
async function recordOfflinePayment(req, invoiceId, { amountPaise, method, paidOn, referenceNumber, note, idempotencyKey }) {
  const result = await transaction(async (session) => {
    const invoice = await MaintenanceInvoice.findOne({ _id: invoiceId, society: req.societyId }).session(session);
    if (!invoice) throw notFound('Invoice');
    if (invoice.status === 'cancelled') throw conflict('This invoice was cancelled', 'INVOICE_CANCELLED');
    const balance = invoice.totalPaise - invoice.paidPaise;
    if (amountPaise > balance) throw badRequest(`Amount exceeds the outstanding balance of ${formatINR(balance)}`);
    if (idempotencyKey) {
      const dup = await Payment.findOne({ society: req.societyId, referenceNumber: `idem:${idempotencyKey}` }).session(session);
      if (dup) return dup;
    }
    const [payment] = await Payment.create(
      [
        {
          society: req.societyId,
          invoice: invoice._id,
          flat: invoice.flat,
          amountPaise,
          channel: 'offline',
          method,
          provider: 'manual',
          status: 'captured',
          statusHistory: [{ status: 'captured', source: 'manual_entry' }],
          referenceNumber: idempotencyKey ? `idem:${idempotencyKey}` : referenceNumber,
          note: [referenceNumber && idempotencyKey ? `Ref: ${referenceNumber}` : null, note].filter(Boolean).join(' · ') || undefined,
          paidOn: paidOn || new Date(),
          recordedBy: req.user._id,
        },
      ],
      { session },
    );
    const { applied } = await applyToInvoice(invoice._id, amountPaise, session);
    payment.appliedPaise = applied;
    await issueReceipt(payment, session);
    await payment.save({ session });
    await postLedgerEntry(
      {
        society: req.societyId,
        date: payment.paidOn,
        direction: 'credit',
        amountPaise,
        account: method === 'cash' ? 'cash' : 'bank',
        category: 'Maintenance collection',
        entryType: 'maintenance_collection',
        sourceType: 'payment',
        sourceId: payment._id,
        memo: `Offline ${method} payment for ${invoice.invoiceNumber}`,
        createdBy: req.user._id,
        eventKey: `payment:${payment._id}:capture`,
      },
      session,
    );
    await audit(req, { action: 'payment.offline_recorded', targetType: 'Payment', targetId: payment._id, summary: `${formatINR(amountPaise)} ${method} for ${invoice.invoiceNumber}` }, session);
    return payment;
  });
  notifyFlatResidents(result.society, result.flat, { type: 'payment', title: 'Payment recorded', body: `${formatINR(result.amountPaise)} recorded by your society office.`, route: 'Receipt', id: result.receipt }).catch(() => {});
  return result;
}

/** Reverse an offline payment (e.g. bounced cheque). Online payments must be refunded through the gateway. */
async function reverseOfflinePayment(req, paymentId, reason) {
  return transaction(async (session) => {
    const payment = await Payment.findOne({ _id: paymentId, society: req.societyId }).session(session);
    if (!payment) throw notFound('Payment');
    if (payment.channel !== 'offline') throw badRequest('Online payments are reversed through a gateway refund');
    if (payment.status === 'reversed') return payment;
    if (!canTransition(payment.status, 'reversed')) throw conflict(`Cannot reverse a ${payment.status} payment`);
    await unapplyFromInvoice(payment.invoice, payment.appliedPaise, session);
    payment.status = 'reversed';
    payment.statusHistory.push({ status: 'reversed', source: 'manual_entry', note: reason });
    await payment.save({ session });
    await postLedgerEntry(
      {
        society: payment.society,
        direction: 'debit',
        amountPaise: payment.amountPaise,
        account: payment.method === 'cash' ? 'cash' : 'bank',
        category: 'Maintenance collection',
        entryType: 'reversal',
        sourceType: 'payment',
        sourceId: payment._id,
        memo: `Reversal: ${reason}`,
        createdBy: req.user._id,
        eventKey: `payment:${payment._id}:reverse`,
      },
      session,
    );
    await audit(req, { action: 'payment.reversed', targetType: 'Payment', targetId: payment._id, summary: reason }, session);
    return payment;
  });
}

async function requestGatewayRefund(req, paymentId, amountPaise, reason) {
  const payment = await Payment.findOne({ _id: paymentId, society: req.societyId });
  if (!payment) throw notFound('Payment');
  if (payment.channel !== 'online' || !payment.providerPaymentId) throw badRequest('Only captured online payments can be refunded');
  if (!['captured', 'partially_refunded'].includes(payment.status)) throw conflict(`Cannot refund a ${payment.status} payment`);
  if (!providerConfigured()) throw unavailable('Payment gateway is not configured', 'PAYMENTS_UNAVAILABLE');
  const max = payment.amountPaise - payment.refundedPaise;
  const amount = Math.min(amountPaise || max, max);
  if (provider.name === 'cashfree') {
    const go = await GatewayOrder.findOne({ orderId: payment.providerOrderId });
    const r = await refundGatewayOrder(go, amount, reason, 'cancel');
    payment.statusHistory.push({ status: payment.status, source: 'refund_requested', note: `Refund ${r.refundId} requested: ${reason}` });
    await Payment.updateOne({ _id: payment._id }, { $push: { statusHistory: payment.statusHistory[payment.statusHistory.length - 1] } });
    await audit(req, { action: 'payment.refund_requested', targetType: 'Payment', targetId: payment._id, summary: `${formatINR(amount)} — ${reason}` });
    notifyUsers([payment.payer].filter(Boolean), { society: payment.society, type: 'payment', title: 'Refund initiated', body: `${formatINR(amount)} refund initiated.`, route: 'Payments' }).catch(() => {});
    return Payment.findById(payment._id);
  }
  const refund = await provider.refund(payment.providerPaymentId, amount, { reason: reason?.slice(0, 200) });
  payment.statusHistory.push({ status: payment.status, source: 'refund_requested', note: `Refund ${refund.id} requested: ${reason}` });
  await payment.save();
  await audit(req, { action: 'payment.refund_requested', targetType: 'Payment', targetId: payment._id, summary: `${formatINR(amount)} — ${reason}` });
  // Ledger and invoice changes happen when the provider confirms via the refund.processed webhook.
  if (refund.status === 'processed') await applyRefund(payment.providerPaymentId, refund.amount, refund.id);
  notifyUsers([payment.payer].filter(Boolean), { society: payment.society, type: 'payment', title: 'Refund initiated', body: `${formatINR(amount)} refund initiated.`, route: 'Payments' }).catch(() => {});
  return payment;
}

logger.debug({ configured: env.paymentsConfigured }, 'Payment gateway configuration loaded');

/** Non-secret runtime capabilities the clients use to show accurate availability states. */
async function config(_req, res) {
  const dayOptions = await adDayOptions();
  res.json({
    apiVersion: 'v1',
    environment: env.NODE_ENV,
    otp: otpStatus$1(),
    passwordLogin: { available: env.RESIDENT_PASSWORD_LOGIN },
    payments: { gatewayConfigured: paymentAvailability({ payments: { onlineEnabled: true } }).available, provider: providerConfigured() ? provider.name : null, mode: providerConfigured() ? env.paymentMode : null },
    uploads: { maxMb: env.MAX_UPLOAD_MB, types: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] },
    ads: { dayOptions },
  });
}

// ---------- address search (geocoding proxy) ----------
/**
 * Clients never call OpenStreetMap directly: this proxy sends Nominatim's required User-Agent, caches answers for
 * 10 minutes and is rate-limited per IP. When the service can't be reached it says so (503), never 500.
 */
const GEOCODER_URL = 'https://nominatim.openstreetmap.org';
const GEOCODER_UA = 'NIVASA/1.0 (+https://adda.skillinnovex.in)';
const GEOCODE_TTL_MS = 10 * 60_000;
const geocodeCache = new Map();
async function nominatim(pathAndQuery) {
  const hit = geocodeCache.get(pathAndQuery);
  if (hit && Date.now() - hit.at < GEOCODE_TTL_MS) return hit.value;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  let json;
  try {
    const r = await fetch(GEOCODER_URL + pathAndQuery, { headers: { 'User-Agent': GEOCODER_UA, Accept: 'application/json', 'Accept-Language': 'en' }, signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    json = await r.json();
  } catch (err) {
    logger.warn({ err: err.message }, 'Geocoder unavailable');
    throw unavailable('Address search is not available right now. Use your current location or move the pin on the map instead.', 'GEOCODER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
  if (geocodeCache.size >= 500) geocodeCache.delete(geocodeCache.keys().next().value);
  geocodeCache.set(pathAndQuery, { at: Date.now(), value: json });
  return json;
}

async function geocodeSearch(req, res) {
  const json = await nominatim('/search?format=jsonv2&limit=5&countrycodes=in&q=' + encodeURIComponent(req.valid.query.q.toLowerCase()));
  const items = (Array.isArray(json) ? json : [])
    .map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon) }))
    .filter((r) => r.label && Number.isFinite(r.lat) && Number.isFinite(r.lng))
    .slice(0, 5);
  res.json({ items });
}

async function geocodeReverse(req, res) {
  const { lat, lng } = req.valid.query;
  const json = await nominatim(`/reverse?format=jsonv2&zoom=18&lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`);
  res.json({ label: json?.display_name || null });
}

async function categories(req, res) {
  const kind = ['complaint', 'service', 'marketplace'].includes(req.query.kind) ? req.query.kind : null;
  if (!kind) throw badRequest('kind must be complaint, service or marketplace');
  const items = await ServiceCategory.find({ kind, society: null, active: true }).sort({ sortOrder: 1, name: 1 }).select('name icon description kind').lean();
  res.json({ items });
}

// ---------- society registration ----------
const presentRegistration = (r) => ({
  referenceCode: r.referenceCode,
  status: r.status,
  societyName: r.societyName,
  city: r.city,
  submittedAt: r.submittedAt,
  reviewedAt: r.reviewedAt,
  decisionReason: r.status === 'rejected' ? r.decisionReason : undefined,
  updatedAt: r.updatedAt,
});

async function attachRegistrationDocs(ids = []) {
  if (!ids.length) return [];
  const docs = await UploadedMedia.find({ _id: { $in: ids }, purpose: 'registration', attachedTo: null }).select('_id').lean();
  if (docs.length !== new Set(ids.map(String)).size) throw badRequest('One or more documents are invalid or already used');
  return docs.map((d) => d._id);
}

async function submitRegistration(req, res) {
  const { submit, documents, location, layoutPlan, ...data } = req.valid.body;
  const accessKey = randomToken(12);
  const referenceCode = `SR-${new Date().getFullYear()}-${shortCode(6)}`;
  const docIds = await attachRegistrationDocs(documents);
  const [planId] = layoutPlan ? await attachRegistrationDocs([layoutPlan]) : [];
  if (planId && docIds.some((d) => String(d) === String(planId))) throw badRequest('Upload the layout plan separately from the other documents');
  const reg = await SocietyRegistration.create({ ...data, ...locationFields(location), documents: docIds, layoutPlan: planId, referenceCode, accessKeyHash: sha256(accessKey), status: submit ? 'submitted' : 'draft', submittedAt: submit ? new Date() : undefined });
  const attached = [...docIds, ...(planId ? [planId] : [])];
  if (attached.length) await UploadedMedia.updateMany({ _id: { $in: attached } }, { attachedTo: `registration:${reg._id}` });
  // The access key is shown once; only its hash is stored.
  res.status(201).json({ ...presentRegistration(reg), accessKey, message: 'Save your reference code and access key to check status later.' });
}

async function findRegistration(referenceCode, accessKey) {
  const reg = await SocietyRegistration.findOne({ referenceCode }).select('+accessKeyHash');
  if (!reg || !safeEqual(reg.accessKeyHash, sha256(accessKey))) throw new AppError(404, 'NOT_FOUND', 'No registration matches that reference code and access key');
  return reg;
}

/** For an approved application: the society code, sign-in email and whether the admin account still needs a password. */
async function approvalDetails(reg) {
  if (reg.status !== 'approved' || !reg.society) return {};
  const [society, user] = await Promise.all([
    Society.findById(reg.society).select('name code status').lean(),
    User.findOne({ email: reg.representative?.email }).select('status').lean(),
  ]);
  return {
    society: society ? { name: society.name, code: society.code, status: society.status } : undefined,
    adminEmail: reg.representative?.email,
    activation: user?.status === 'pending_setup' ? 'required' : 'done',
  };
}

async function registrationStatus$1(req, res) {
  const reg = await findRegistration(req.valid.body.referenceCode, req.valid.body.accessKey);
  res.json({ ...presentRegistration(reg), ...(await approvalDetails(reg)) });
}

/**
 * The registrant activates the approved society's admin account by proving they hold the reference code
 * AND the one-time access key, then choosing a password. Works without email delivery.
 */
async function activateRegistration(req, res) {
  const { referenceCode, accessKey, password } = req.valid.body;
  const reg = await findRegistration(referenceCode, accessKey);
  if (reg.status !== 'approved' || !reg.society) throw badRequest('This application has not been approved yet.');
  validatePasswordStrength(password);
  const user = await User.findOne({ email: reg.representative?.email });
  if (!user || !(await SocietyStaff.exists({ society: reg.society, user: user._id, role: 'admin' }))) throw notFound('Admin account');
  if (user.status !== 'pending_setup') throw conflict('This account is already active. Sign in with your email and password.', 'ALREADY_ACTIVATED');
  user.passwordHash = await hashPassword(password);
  user.passwordSetupTokenHash = undefined;
  user.passwordSetupExpiresAt = undefined;
  user.status = 'active';
  user.failedLoginCount = 0;
  await user.save();
  req.user = user;
  await audit(req, { action: 'auth.registration_activated', society: reg.society, targetType: 'User', targetId: user._id, summary: reg.referenceCode });
  res.json({ ok: true, email: user.email, ...(await approvalDetails(reg)) });
}

async function updateRegistration(req, res) {
  const { referenceCode, accessKey, submit, documents, location, layoutPlan, ...data } = req.valid.body;
  const reg = await findRegistration(referenceCode, accessKey);
  if (!['draft', 'rejected'].includes(reg.status)) throw badRequest('Only drafts or rejected applications can be edited');
  Object.assign(reg, data);
  if (layoutPlan && String(layoutPlan) !== String(reg.layoutPlan || '')) {
    const [planId] = await attachRegistrationDocs([layoutPlan]);
    reg.layoutPlan = planId;
    await UploadedMedia.updateOne({ _id: planId }, { attachedTo: `registration:${reg._id}` });
  }
  if (location === null) {
    reg.location = undefined;
    reg.locationLabel = undefined;
  } else if (location) {
    reg.location = toGeoPoint(location);
    reg.locationLabel = location.label || undefined;
  }
  if (documents?.length) {
    const ids = await attachRegistrationDocs(documents);
    reg.documents.push(...ids);
    await UploadedMedia.updateMany({ _id: { $in: ids } }, { attachedTo: `registration:${reg._id}` });
  }
  if (submit) {
    reg.status = 'submitted';
    reg.submittedAt = new Date();
    reg.decisionReason = undefined;
  }
  await reg.save();
  res.json(presentRegistration(reg));
}

async function uploadRegistrationDocument(req, res) {
  const media = await storeUpload(req.file, { owner: undefined, purpose: 'registration' });
  res.status(201).json({ _id: media._id, mimeType: media.mimeType, size: media.size, originalName: media.originalName });
}

// ---------- society discovery for residents ----------
async function searchSocieties(req, res) {
  const { q, city, page = 1 } = req.valid.query;
  const filter = { status: 'active' };
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: rx }, { area: rx }, { city: rx }, { code: q.toUpperCase() }];
  }
  if (city) filter.city = new RegExp(`^${escapeRegex(city)}$`, 'i');
  const items = await Society.find(filter).select('name code area city state pincode').sort({ name: 1 }).skip((page - 1) * 20).limit(20).lean();
  res.json({ items, page });
}

async function societyBuildings(req, res) {
  const society = await Society.findOne({ _id: req.params.id, status: 'active' }).select('name code area city').lean();
  if (!society) throw notFound('Society');
  const buildings = await Building.find({ society: society._id, active: true }).select('name floors').sort({ name: 1 }).lean();
  res.json({ society, buildings });
}

// ---------- media ----------
/**
 * Serves stored files. Public media is open; other media requires a valid signed URL (issued only by
 * endpoints that already authorized the parent record).
 */
async function serveMedia(req, res) {
  if (!isObjectId(req.params.id)) throw notFound('File');
  const media = await UploadedMedia.findById(req.params.id).lean();
  if (!media) throw notFound('File');
  if (media.visibility !== 'public' && !verifyMediaSignature(String(media._id), req.query.exp, req.query.sig)) {
    throw new AppError(403, 'FORBIDDEN', 'This link has expired or is invalid');
  }
  const full = resolveStoragePath(media.storageKey);
  if (!fs$1.existsSync(full)) throw notFound('File');
  res.setHeader('Content-Type', media.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', media.visibility === 'public' ? 'public, max-age=86400' : 'private, max-age=3600');
  if (media.mimeType === 'application/pdf') res.setHeader('Content-Disposition', `inline; filename="${(media.originalName || 'document.pdf').replace(/[^\w.-]/g, '_')}"`);
  // Byte ranges: video players (iOS AVPlayer always, Android when seeking) ask for parts of the file.
  const size = fs$1.statSync(full).size;
  res.setHeader('Accept-Ranges', 'bytes');
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (!range[1]) end = size - 1;
    if (start >= size || start > end) {
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.status(416).end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    return fs$1.createReadStream(full, { start, end }).pipe(res);
  }
  res.setHeader('Content-Length', String(size));
  fs$1.createReadStream(full).pipe(res);
}

const UPLOAD_PURPOSES = ['complaint', 'post', 'property', 'marketplace', 'service', 'product', 'expense', 'announcement', 'avatar', 'kyc', 'vendor_logo', 'society_logo'];
async function uploadMedia(req, res) {
  const purpose = req.body?.purpose;
  if (!UPLOAD_PURPOSES.includes(purpose)) throw badRequest(`purpose must be one of ${UPLOAD_PURPOSES.join(', ')}`);
  // Property / service photos, KYC documents and the shop logo belong to vendor accounts only.
  if (['property', 'service', 'kyc', 'vendor_logo'].includes(purpose) && req.user.accountType !== 'vendor') {
    throw new AppError(403, 'VENDOR_ONLY', 'Only vendor accounts can upload these files');
  }
  // Society logo: staff who may change the society profile (or the platform owner acting in a society workspace).
  if (purpose === 'society_logo') {
    const panelAdmin = isPlatformAdmin(req.user) && req.client === 'panel';
    if (!panelAdmin) {
      const staff = await SocietyStaff.find({ user: req.user._id, status: 'active', role: { $ne: 'gateman' } }).select('role').lean();
      if (req.client !== 'panel' || !staff.some((s) => hasPermission(s.role, 'society.manage'))) throw new AppError(403, 'FORBIDDEN', 'Only society admins can upload the society logo');
    }
  }
  // Society-scoped uploads are tagged with the caller's verified society (resident or staff), never a client value.
  let society;
  if (['complaint', 'post'].includes(purpose)) {
    const m = await SocietyMembership.findOne({ user: req.user._id, status: 'approved' }).select('society').lean();
    if (!m) throw new AppError(403, 'MEMBERSHIP_REQUIRED', 'Join a society to attach files here');
    society = m.society;
  } else if (['expense', 'announcement'].includes(purpose)) {
    const s = await SocietyStaff.findOne({ user: req.user._id, status: 'active', role: { $ne: 'gateman' } }).select('society').lean();
    if (!s) throw new AppError(403, 'FORBIDDEN', 'Only society staff can upload these files');
    society = s.society;
  }
  const media = await storeUpload(req.file, { owner: req.user._id, society, purpose });
  res.status(201).json({ _id: media._id, url: mediaUrl(media), mimeType: media.mimeType, size: media.size, originalName: media.originalName });
}

const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const toHHMM = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const ACTIVE = ['pending', 'confirmed'];

function facilitySlots(facility, date) {
  const open = toMinutes(facility.openTime);
  const close = toMinutes(facility.closeTime);
  const slots = [];
  for (let t = open; t + facility.slotMinutes <= close; t += facility.slotMinutes) {
    slots.push({ startTime: toHHMM(t), endTime: toHHMM(t + facility.slotMinutes), start: istDate(date, toHHMM(t)), end: istDate(date, toHHMM(t + facility.slotMinutes)) });
  }
  return slots;
}

async function availability(facility, date) {
  const dayStart = istDate(date, '00:00');
  const dayEnd = new Date(dayStart.getTime() + 86400_000);
  const bookings = await FacilityBooking.find({ facility: facility._id, status: { $in: ACTIVE }, start: { $lt: dayEnd }, end: { $gt: dayStart } }).select('start end status').lean();
  const now = new Date();
  return facilitySlots(facility, date).map((s) => {
    const clash = bookings.find((b) => b.start < s.end && b.end > s.start);
    return { startTime: s.startTime, endTime: s.endTime, available: !clash && s.start > now, status: clash ? clash.status : s.start <= now ? 'past' : 'free' };
  });
}

/**
 * Overlap-safe booking. Inside a transaction we bump facility.bookingVersion first: concurrent transactions
 * touching the same facility hit a write conflict, so the overlap check + insert are effectively serialized.
 */
async function createBooking({ societyId, membership, user, facilityId, date, startTime, endTime, purpose }) {
  const facility = await Facility.findOne({ _id: facilityId, society: societyId, active: true });
  if (!facility) throw notFound('Facility');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('Date must be YYYY-MM-DD');
  const slots = facilitySlots(facility, date);
  const first = slots.find((s) => s.startTime === startTime);
  const last = slots.find((s) => s.endTime === (endTime || first?.endTime));
  if (!first || !last || last.end <= first.start) throw badRequest('Choose a valid time slot within opening hours');
  if (first.start <= new Date()) throw badRequest('This slot has already started');
  const maxDate = new Date(Date.now() + facility.maxAdvanceDays * 86400_000);
  if (first.start > maxDate) throw badRequest(`Bookings open ${facility.maxAdvanceDays} days in advance`);
  const hours = (last.end - first.start) / 3600_000;
  const slotCount = Math.round((last.end - first.start) / (facility.slotMinutes * 60000));

  return mongoose.connection.transaction(async (session) => {
    await Facility.updateOne({ _id: facility._id }, { $inc: { bookingVersion: 1 } }, { session });
    const clash = await FacilityBooking.findOne({ facility: facility._id, status: { $in: ACTIVE }, start: { $lt: last.end }, end: { $gt: first.start } }).session(session);
    if (clash) throw conflict('This slot is no longer available. Pick another time.', 'SLOT_TAKEN');
    const [booking] = await FacilityBooking.create(
      [
        {
          society: societyId,
          facility: facility._id,
          user: user._id,
          membership: membership._id,
          start: first.start,
          end: last.end,
          date,
          feePaise: facility.feePaise * slotCount,
          purpose,
          status: facility.requiresApproval ? 'pending' : 'confirmed',
        },
      ],
      { session },
    );
    booking._hours = hours;
    return booking;
  });
}

const todayIST = () => istDay();

const AUDIT_DISCLAIMER =
  'This is a system-generated, audit-supporting statement prepared from records entered in AddaApp. It is not a certified or statutory audit report. Formal audits must be performed by a qualified professional.';

const oid = (v) => new mongoose.Types.ObjectId(String(v));

function range({ from, to }) {
  if (!from || !to) throw badRequest('from and to dates (YYYY-MM-DD) are required');
  const start = istDate(from);
  const end = new Date(istDate(to).getTime() + 86400_000);
  if (end <= start) throw badRequest('to must be on or after from');
  return { start, end };
}

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

/** Each builder returns { title, subtitle, columns, rows, totals, summary, notes }. Money columns are paise. */
const builders = {
  async 'collection-monthly'(society, q) {
    if (!/^\d{4}-\d{2}$/.test(q.period || '')) throw badRequest('period (YYYY-MM) is required');
    const invoices = await MaintenanceInvoice.find({ society: society._id, period: q.period, active: true }).populate('flat', 'number').populate('building', 'name').sort({ invoiceNumber: 1 }).lean();
    const rows = invoices.map((i) => ({ invoice: i.invoiceNumber, unit: `${i.building?.name || ''} ${i.flat?.number || ''}`.trim(), billed: i.totalPaise, collected: i.paidPaise, due: i.totalPaise - i.paidPaise, status: i.status }));
    const totals = { billed: sum(rows, 'billed'), collected: sum(rows, 'collected'), due: sum(rows, 'due') };
    return {
      title: `Maintenance collection — ${periodLabel(q.period)}`,
      columns: [col('invoice', 'Invoice'), col('unit', 'Unit'), money('billed', 'Billed'), money('collected', 'Collected'), money('due', 'Outstanding'), col('status', 'Status')],
      rows,
      totals,
      summary: [['Invoices', rows.length], ['Collection rate', totals.billed ? `${((totals.collected / totals.billed) * 100).toFixed(1)}%` : '—']],
    };
  },

  async 'collection-yearly'(society, q) {
    const year = Number(q.year);
    if (!year || year < 2000 || year > 2100) throw badRequest('year is required');
    const agg = await MaintenanceInvoice.aggregate([
      { $match: { society: society._id, active: true, period: { $gte: `${year}-01`, $lte: `${year}-12` } } },
      { $group: { _id: '$period', billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' }, invoices: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
    const rows = agg.map((r) => ({ period: periodLabel(r._id), invoices: r.invoices, billed: r.billed, collected: r.collected, due: r.billed - r.collected }));
    return {
      title: `Maintenance collection — ${year}`,
      columns: [col('period', 'Month'), col('invoices', 'Invoices'), money('billed', 'Billed'), money('collected', 'Collected'), money('due', 'Outstanding')],
      rows,
      totals: { billed: sum(rows, 'billed'), collected: sum(rows, 'collected'), due: sum(rows, 'due') },
    };
  },

  async 'dues'(society) {
    const agg = await MaintenanceInvoice.aggregate([
      { $match: { society: society._id, active: true, status: { $in: ['unpaid', 'partially_paid'] } } },
      { $group: { _id: '$flat', due: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } }, invoices: { $sum: 1 }, oldest: { $min: '$dueDate' } } },
      { $sort: { due: -1 } },
    ]);
    const flats = await Flat.find({ _id: { $in: agg.map((a) => a._id) } }).populate('building', 'name').lean();
    const byId = Object.fromEntries(flats.map((f) => [String(f._id), f]));
    const rows = agg.map((a) => ({ unit: `${byId[String(a._id)]?.building?.name || ''} ${byId[String(a._id)]?.number || ''}`.trim(), invoices: a.invoices, oldest: fmtDate(a.oldest), due: a.due }));
    return { title: 'Flat-wise pending dues', columns: [col('unit', 'Unit'), col('invoices', 'Open invoices'), col('oldest', 'Oldest due date'), money('due', 'Outstanding')], rows, totals: { due: sum(rows, 'due') } };
  },

  async 'resident-statement'(society, q) {
    if (!q.flatId) throw badRequest('flatId is required');
    const flat = await Flat.findOne({ _id: q.flatId, society: society._id }).populate('building', 'name').lean();
    if (!flat) throw badRequest('Unknown flat');
    const [invoices, payments, members] = await Promise.all([
      MaintenanceInvoice.find({ society: society._id, flat: flat._id, active: true }).lean(),
      Payment.find({ society: society._id, flat: flat._id, status: { $in: ['captured', 'partially_refunded', 'refunded', 'reversed'] } }).populate('receipt', 'receiptNumber').lean(),
      SocietyMembership.find({ society: society._id, flat: flat._id, status: 'approved' }).populate('user', 'name phone').lean(),
    ]);
    const events = [
      ...invoices.map((i) => ({ date: i.issuedAt, ref: i.invoiceNumber, particulars: `Bill ${periodLabel(i.period)}`, debit: i.totalPaise, credit: 0 })),
      ...payments.map((p) => ({ date: p.paidOn || p.createdAt, ref: p.receipt?.receiptNumber || '', particulars: `Payment (${p.method})${p.status === 'reversed' ? ' — reversed' : ''}`, debit: 0, credit: p.status === 'reversed' ? 0 : p.amountPaise - p.refundedPaise })),
    ].sort((a, b) => new Date(a.date) - new Date(b.date));
    let running = 0;
    const rows = events.map((e) => {
      running += e.debit - e.credit;
      return { ...e, date: fmtDate(e.date), balance: running };
    });
    return {
      title: `Resident statement — ${flat.building?.name || ''} ${flat.number}`,
      subtitle: members.map((m) => `${m.user?.name || 'Resident'} (${m.residentType})`).join(', '),
      columns: [col('date', 'Date'), col('ref', 'Reference'), col('particulars', 'Particulars'), money('debit', 'Debit'), money('credit', 'Credit'), money('balance', 'Balance')],
      rows,
      totals: { debit: sum(rows, 'debit'), credit: sum(rows, 'credit') },
      summary: [['Closing balance due', plainINR(running)]],
    };
  },

  async 'income-expense'(society, q) {
    const { start, end } = range(q);
    const [opening, totals, byCategory] = await Promise.all([
      balanceBefore(society._id, start),
      ledgerTotals(society._id, { from: start, to: end }),
      FinancialLedgerEntry.aggregate([
        { $match: { society: society._id, date: { $gte: start, $lt: end } } },
        { $group: { _id: { category: '$category', direction: '$direction' }, total: { $sum: '$amountPaise' } } },
        { $sort: { '_id.direction': 1, total: -1 } },
      ]),
    ]);
    const rows = byCategory.map((r) => ({ category: r._id.category, type: r._id.direction === 'credit' ? 'Income' : 'Expense', income: r._id.direction === 'credit' ? r.total : 0, expense: r._id.direction === 'debit' ? r.total : 0 }));
    return {
      title: 'Income & expense summary',
      subtitle: `${q.from} to ${q.to}`,
      columns: [col('category', 'Category'), col('type', 'Type'), money('income', 'Income'), money('expense', 'Expense')],
      rows,
      totals: { income: totals.creditsPaise, expense: totals.debitsPaise },
      summary: [['Opening balance', plainINR(opening)], ['Total income', plainINR(totals.creditsPaise)], ['Total expense', plainINR(totals.debitsPaise)], ['Closing balance', plainINR(opening + totals.netPaise)]],
      data: { openingPaise: opening, closingPaise: opening + totals.netPaise, incomePaise: totals.creditsPaise, expensePaise: totals.debitsPaise, byAccount: totals.byAccount },
    };
  },

  async 'vendor-expenditure'(society, q) {
    const { start, end } = range(q);
    const agg = await Expense.aggregate([
      { $match: { society: society._id, status: 'recorded', paidOn: { $gte: start, $lt: end } } },
      { $group: { _id: { $ifNull: ['$vendor', '(No vendor)'] }, total: { $sum: '$amountPaise' }, count: { $sum: 1 }, categories: { $addToSet: '$category' } } },
      { $sort: { total: -1 } },
    ]);
    const rows = agg.map((a) => ({ vendor: a._id, categories: a.categories.join(', '), count: a.count, total: a.total }));
    return { title: 'Vendor expenditure', subtitle: `${q.from} to ${q.to}`, columns: [col('vendor', 'Vendor'), col('categories', 'Categories'), col('count', 'Payments'), money('total', 'Total paid')], rows, totals: { total: sum(rows, 'total') } };
  },

  async 'ledger'(society, q) {
    const { start, end } = range(q);
    const opening = await balanceBefore(society._id, start);
    const entries = await FinancialLedgerEntry.find({ society: society._id, date: { $gte: start, $lt: end } }).sort({ date: 1, _id: 1 }).limit(10000).lean();
    let running = opening;
    const rows = entries.map((e) => {
      running += e.direction === 'credit' ? e.amountPaise : -e.amountPaise;
      return { date: fmtDate(e.date), type: e.entryType.replace(/_/g, ' '), category: e.category, account: e.account, memo: e.memo || '', credit: e.direction === 'credit' ? e.amountPaise : 0, debit: e.direction === 'debit' ? e.amountPaise : 0, balance: running };
    });
    return {
      title: 'Transaction ledger',
      subtitle: `${q.from} to ${q.to}`,
      columns: [col('date', 'Date'), col('type', 'Type'), col('category', 'Category'), col('account', 'Account'), col('memo', 'Memo'), money('credit', 'Credit'), money('debit', 'Debit'), money('balance', 'Balance')],
      rows,
      totals: { credit: sum(rows, 'credit'), debit: sum(rows, 'debit') },
      summary: [['Opening balance', plainINR(opening)], ['Closing balance', plainINR(running)]],
    };
  },

  async 'audit-summary'(society, q) {
    const ie = await builders['income-expense'](society, q);
    const { start, end } = range(q);
    const [billing, gateway, offline, expenses, voided] = await Promise.all([
      MaintenanceInvoice.aggregate([{ $match: { society: society._id, active: true, issuedAt: { $gte: start, $lt: end } } }, { $group: { _id: null, billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' }, n: { $sum: 1 } } }]),
      Payment.aggregate([{ $match: { society: society._id, channel: 'online', status: { $in: ['captured', 'partially_refunded', 'refunded'] }, paidOn: { $gte: start, $lt: end } } }, { $group: { _id: null, total: { $sum: '$amountPaise' }, refunded: { $sum: '$refundedPaise' }, n: { $sum: 1 } } }]),
      Payment.aggregate([{ $match: { society: society._id, channel: 'offline', status: 'captured', paidOn: { $gte: start, $lt: end } } }, { $group: { _id: '$method', total: { $sum: '$amountPaise' }, n: { $sum: 1 } } }]),
      Expense.aggregate([{ $match: { society: society._id, status: 'recorded', paidOn: { $gte: start, $lt: end } } }, { $group: { _id: '$category', total: { $sum: '$amountPaise' }, n: { $sum: 1 } } }, { $sort: { total: -1 } }]),
      Expense.countDocuments({ society: society._id, status: 'voided', voidedAt: { $gte: start, $lt: end } }),
    ]);
    const rows = [
      { section: 'Billing', item: `Invoices issued (${billing[0]?.n || 0})`, amount: billing[0]?.billed || 0 },
      { section: 'Billing', item: 'Collected against these invoices', amount: billing[0]?.collected || 0 },
      { section: 'Gateway', item: `Online payments captured (${gateway[0]?.n || 0})`, amount: gateway[0]?.total || 0 },
      { section: 'Gateway', item: 'Refunded to residents', amount: gateway[0]?.refunded || 0 },
      ...offline.map((o) => ({ section: 'Offline', item: `${o._id} (${o.n})`, amount: o.total })),
      ...expenses.map((e) => ({ section: 'Expenses', item: `${e._id} (${e.n})`, amount: e.total })),
    ];
    return {
      title: 'Audit-supporting financial statement',
      subtitle: `${q.from} to ${q.to}`,
      columns: [col('section', 'Section'), col('item', 'Item'), money('amount', 'Amount')],
      rows,
      summary: [...ie.summary, ['Voided expense records in period', voided]],
      notes: [AUDIT_DISCLAIMER],
    };
  },
};

function col(key, label) {
  return { key, label, type: 'text' };
}
function money(key, label) {
  return { key, label, type: 'money' };
}
function sum(rows, key) {
  return rows.reduce((s, r) => s + (r[key] || 0), 0);
}

const REPORT_TYPES = Object.keys(builders);

async function buildReport(society, type, query) {
  const builder = builders[type];
  if (!builder) throw badRequest(`Unknown report. Use one of: ${REPORT_TYPES.join(', ')}`);
  const report = await builder({ ...society, _id: oid(society._id) }, query);
  report.society = { name: society.name, address: [society.addressLine, society.area, society.city, society.pincode].filter(Boolean).join(', ') };
  report.generatedAt = new Date().toISOString();
  report.notes = report.notes || ['System-generated report. Not a certified or statutory audit.'];
  return report;
}

/** Single payment receipt as a PDF stream. */
function receiptToPdf({ receipt, society, invoice, flat, payment }) {
  const doc = new PDFDocument({ size: 'A5', margin: 36 });
  const w = doc.page.width - 72;
  doc.fontSize(14).font('Helvetica-Bold').fillColor('#0f3963').text(society.name, { width: w });
  doc.fontSize(8).font('Helvetica').fillColor('#555').text([society.addressLine, society.area, society.city, society.pincode].filter(Boolean).join(', '), { width: w });
  doc.moveDown(0.8).fontSize(13).fillColor('#111').font('Helvetica-Bold').text('Payment Receipt');
  doc.moveDown(0.5).fontSize(9);
  const row = (k, v) => doc.font('Helvetica').fillColor('#555').text(k, { continued: true }).font('Helvetica-Bold').fillColor('#111').text(`  ${v ?? '—'}`);
  row('Receipt number:', receipt.receiptNumber);
  row('Date:', fmtDate(receipt.issuedAt));
  row('Received from:', receipt.issuedToName || 'Resident');
  row('Unit:', `${flat?.building?.name || ''} ${flat?.number || ''}`.trim());
  row('Against invoice:', `${invoice?.invoiceNumber} (${invoice ? periodLabel(invoice.period) : ''})`);
  row('Payment mode:', receipt.method);
  if (payment?.providerPaymentId) row('Transaction ID:', payment.providerPaymentId);
  if (payment?.status && payment.status !== 'captured') row('Status:', payment.status.replace(/_/g, ' '));
  doc.moveDown(0.8).fontSize(16).font('Helvetica-Bold').fillColor('#0f3963').text(plainINR(receipt.amountPaise));
  doc.moveDown(1).fontSize(7).font('Helvetica-Oblique').fillColor('#777').text('This is a computer-generated receipt issued by AddaApp on behalf of the society and does not require a signature.', { width: w });
  doc.end();
  return doc;
}

function reportToPdf(report) {
  const doc = new PDFDocument({ size: 'A4', layout: report.columns.length > 6 ? 'landscape' : 'portrait', margin: 36 });
  const width = doc.page.width - 72;
  doc.fontSize(15).font('Helvetica-Bold').text(report.society.name);
  doc.fontSize(8).font('Helvetica').fillColor('#555').text(report.society.address);
  doc.moveDown(0.6).fontSize(13).fillColor('#0f3963').font('Helvetica-Bold').text(report.title);
  if (report.subtitle) doc.fontSize(9).fillColor('#444').font('Helvetica').text(report.subtitle);
  doc.fontSize(7).fillColor('#777').text(`Generated ${new Date(report.generatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`);
  doc.moveDown(0.6);

  if (report.summary?.length) {
    doc.fontSize(9).fillColor('#111');
    for (const [k, v] of report.summary) doc.font('Helvetica-Bold').text(`${k}: `, { continued: true }).font('Helvetica').text(String(v));
    doc.moveDown(0.6);
  }

  const colW = width / report.columns.length;
  const drawRow = (cells, bold, fill) => {
    const y = doc.y;
    const h = 16;
    if (y + h > doc.page.height - 50) {
      doc.addPage();
      return drawRow(cells, bold, fill);
    }
    if (fill) doc.rect(36, y, width, h).fill(fill);
    doc.fillColor('#111').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5);
    cells.forEach((c, i) => doc.text(String(c ?? ''), 36 + i * colW + 3, y + 4, { width: colW - 6, height: h - 4, ellipsis: true, align: report.columns[i].type === 'money' ? 'right' : 'left', lineBreak: false }));
    doc.x = 36;
    doc.y = y + h;
  };
  drawRow(report.columns.map((c) => c.label), true, '#e8eef6');
  if (!report.rows.length) drawRow(['No records for this selection', ...report.columns.slice(1).map(() => '')], false);
  report.rows.forEach((r, idx) => drawRow(report.columns.map((c) => (c.type === 'money' ? plainINR(r[c.key]) : r[c.key])), false, idx % 2 ? '#f7f9fc' : null));
  if (report.totals) drawRow(report.columns.map((c, i) => (i === 0 ? 'Total' : report.totals[c.key] !== undefined ? plainINR(report.totals[c.key]) : '')), true, '#e8eef6');

  doc.moveDown(1);
  doc.fontSize(7).fillColor('#666').font('Helvetica-Oblique');
  for (const n of report.notes) doc.text(n, 36, doc.y, { width });
  doc.end();
  return doc;
}

async function reportToXlsx(report) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AddaApp';
  const ws = wb.addWorksheet(report.title.slice(0, 31).replace(/[\\/*?:[\]]/g, ' '));
  ws.addRow([report.society.name]).font = { bold: true, size: 13 };
  ws.addRow([report.title]).font = { bold: true, size: 12 };
  if (report.subtitle) ws.addRow([report.subtitle]);
  for (const [k, v] of report.summary || []) ws.addRow([k, v]);
  ws.addRow([]);
  const header = ws.addRow(report.columns.map((c) => c.label));
  header.font = { bold: true };
  header.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF6' } }));
  for (const r of report.rows) ws.addRow(report.columns.map((c) => (c.type === 'money' ? (r[c.key] || 0) / 100 : r[c.key])));
  if (report.totals) {
    const t = ws.addRow(report.columns.map((c, i) => (i === 0 ? 'Total' : report.totals[c.key] !== undefined ? report.totals[c.key] / 100 : null)));
    t.font = { bold: true };
  }
  report.columns.forEach((c, i) => {
    const column = ws.getColumn(i + 1);
    column.width = c.type === 'money' ? 16 : 22;
    if (c.type === 'money') column.numFmt = '"₹"#,##0.00';
  });
  ws.addRow([]);
  for (const n of report.notes) ws.addRow([n]).font = { italic: true, size: 9 };
  return wb.xlsx.writeBuffer();
}

const STAFF_ALERT_ROLES = ['admin', 'secretary', 'manager'];
async function alertStaff(societyId, payload, roles = STAFF_ALERT_ROLES) {
  const staff = await SocietyStaff.find({ society: societyId, status: 'active', role: { $in: roles } }).select('user').lean();
  return notifyUsers(staff.map((s) => s.user), { ...payload, society: societyId }).catch(() => {});
}

async function categoriesFor(kind, societyId) {
  return ServiceCategory.find({ kind, active: true, $or: [{ society: null }, ...(societyId ? [{ society: societyId }] : [])] })
    .sort({ sortOrder: 1, name: 1 })
    .select('name icon description kind society')
    .lean();
}

// ======================= Membership =======================
async function requestMembership(req, res) {
  if (req.user.accountType === 'vendor') throw forbidden('Vendor accounts are not part of any society. Use a member account to join your society.', 'VENDOR_NO_SOCIETY');
  const { societyId, buildingId, flatNumber, residentType, name, note } = req.valid.body;
  const society = await Society.findOne({ _id: societyId, status: 'active' }).lean();
  if (!society) throw notFound('Society');
  const building = await Building.findOne({ _id: buildingId, society: society._id, active: true }).lean();
  if (!building) throw badRequest('Select a building from this society');
  const flat = await Flat.findOne({ society: society._id, building: building._id, number: flatNumber.trim().toUpperCase(), active: true }).lean();
  if (!flat) throw new AppError(400, 'FLAT_NOT_FOUND', `Flat ${flatNumber.toUpperCase()} is not registered in ${building.name}. Check the number or ask your society office to add it.`);
  if (!req.user.name && !name) throw badRequest('Please add your full name');
  if (name) {
    req.user.name = name;
    await req.user.save();
  }
  const existing = await SocietyMembership.findOne({ user: req.user._id, flat: flat._id, live: true }).lean();
  if (existing) throw conflict(existing.status === 'approved' ? 'You are already a member for this flat' : 'You already have a pending request for this flat', 'MEMBERSHIP_EXISTS');
  const membership = await SocietyMembership.create({ society: society._id, user: req.user._id, building: building._id, flat: flat._id, residentType, note });
  alertStaff(society._id, { type: 'membership', title: 'New resident request', body: `${req.user.name} requested to join ${building.name} ${flat.number}.`, route: 'memberships', id: membership._id }, ['admin', 'secretary']);
  res.status(201).json({ _id: membership._id, status: membership.status, society: { _id: society._id, name: society.name }, building: { _id: building._id, name: building.name }, flat: { _id: flat._id, number: flat.number } });
}

async function myMemberships(req, res) {
  const items = await SocietyMembership.find({ user: req.user._id }).sort({ updatedAt: -1 }).populate('society', 'name code city area status').populate('building', 'name').populate('flat', 'number floor').lean();
  res.json({ items });
}

async function cancelMembership(req, res) {
  const m = await SocietyMembership.findOne({ _id: req.valid.params.id, user: req.user._id });
  if (!m) throw notFound('Membership');
  if (!['pending', 'approved'].includes(m.status)) throw badRequest('This request is already closed');
  m.status = 'cancelled';
  m.live = false;
  await m.save();
  res.json({ _id: m._id, status: m.status });
}

// ======================= Home =======================
async function home(req, res) {
  const m = req.membership;
  const [society, flat, dues, nextInvoice, openComplaints, announcements, bookings, unread, openPolls] = await Promise.all([
    Society.findById(req.societyId).select('name code city area logo').populate('logo').lean(),
    Flat.findById(m.flat).populate('building', 'name').lean(),
    flatOutstanding(m.flat),
    MaintenanceInvoice.findOne({ flat: m.flat, active: true, status: { $in: ['unpaid', 'partially_paid'] } }).sort({ dueDate: 1 }).lean({ virtuals: true }),
    Complaint.countDocuments({ society: req.societyId, raisedBy: req.user._id, status: { $in: ['pending', 'assigned', 'in_progress'] } }),
    Announcement.find({ $or: [{ society: req.societyId }, { scope: 'platform' }], status: 'published' }).sort({ createdAt: -1 }).limit(3).select('title category important createdAt').lean(),
    FacilityBooking.find({ user: req.user._id, society: req.societyId, status: { $in: ['pending', 'confirmed'] }, end: { $gt: new Date() } }).sort({ start: 1 }).limit(3).populate('facility', 'name icon').lean(),
    Notification.countDocuments({ user: req.user._id, readAt: null }),
    Poll.countDocuments({ society: req.societyId, status: 'open' }),
  ]);
  const payments = await paymentAvailability(await Society.findById(req.societyId).select('payments').lean());
  res.json({
    society: society ? { ...society, logo: undefined, logoUrl: mediaUrl(society.logo) } : society, // logo shown in the member home header
    membership: { _id: m._id, residentType: m.residentType, flat: { _id: flat?._id, number: flat?.number, building: flat?.building?.name } },
    dues: { ...dues, nextInvoice: nextInvoice ? { _id: nextInvoice._id, period: nextInvoice.period, invoiceNumber: nextInvoice.invoiceNumber, totalPaise: nextInvoice.totalPaise, balancePaise: nextInvoice.totalPaise - nextInvoice.paidPaise, dueDate: nextInvoice.dueDate, overdue: nextInvoice.dueDate < new Date() } : null },
    openComplaints,
    announcements,
    upcomingBookings: bookings.map((b) => ({ _id: b._id, facility: b.facility?.name, icon: b.facility?.icon, start: b.start, end: b.end, status: b.status })),
    unreadNotifications: unread,
    openPolls,
    paymentsAvailable: payments.available,
  });
}

// ======================= Complaints =======================
const presentComplaint = (c) => ({ ...c, media: presentMedia(c.media), category: c.category ? { _id: c.category._id, name: c.category.name, icon: c.category.icon } : null });

async function complaintCategories(req, res) {
  res.json({ items: await categoriesFor('complaint', req.societyId) });
}

async function createComplaint(req, res) {
  const { categoryId, title, description, priority, media } = req.valid.body;
  const category = await ServiceCategory.findOne({ _id: categoryId, kind: 'complaint', active: true, $or: [{ society: null }, { society: req.societyId }] }).lean();
  if (!category) throw badRequest('Choose a valid complaint category');
  const mediaIds = await claimMedia(media, { owner: req.user._id, purpose: 'complaint' });
  const seq = await nextSequence(`complaint:${req.societyId}`);
  const complaint = await Complaint.create({
    society: req.societyId,
    ticketNumber: `CMP-${String(seq).padStart(5, '0')}`,
    raisedBy: req.user._id,
    membership: req.membership._id,
    flat: req.membership.flat,
    category: category._id,
    title,
    description,
    priority,
    media: mediaIds,
    timeline: [{ status: 'pending', note: 'Complaint submitted', by: req.user._id, byRole: 'resident' }],
  });
  alertStaff(req.societyId, { type: 'complaint', title: `New complaint ${complaint.ticketNumber}`, body: `${category.name}: ${title}`, route: 'complaints', id: complaint._id });
  res.status(201).json(complaint);
}

async function myComplaints(req, res) {
  const filter = { society: req.societyId, raisedBy: req.user._id };
  if (req.valid.query.status) filter.status = req.valid.query.status;
  const page = await pagedFind(Complaint, filter, req.valid.query, { populate: [{ path: 'category', select: 'name icon' }], select: '-timeline' });
  res.json({ ...page, items: page.items.map((c) => ({ ...c, category: c.category ? { _id: c.category._id, name: c.category.name, icon: c.category.icon } : null, media: undefined })) });
}

async function ownComplaint(req) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: req.societyId, raisedBy: req.user._id });
  if (!c) throw notFound('Complaint');
  return c;
}

async function getComplaint(req, res) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: req.societyId, raisedBy: req.user._id })
    .populate('category', 'name icon')
    .populate('media')
    .populate('currentAssignment', 'assigneeName assigneeType createdAt')
    .populate('timeline.by', 'name')
    .lean();
  if (!c) throw notFound('Complaint');
  res.json(presentComplaint(c));
}

async function commentOnComplaint(req, res) {
  const c = await ownComplaint(req);
  if (['closed', 'rejected'].includes(c.status)) throw badRequest('This complaint is closed');
  c.timeline.push({ status: c.status, note: req.valid.body.note, by: req.user._id, byRole: 'resident' });
  await c.save();
  alertStaff(req.societyId, { type: 'complaint', title: `Update on ${c.ticketNumber}`, body: req.valid.body.note.slice(0, 120), route: 'complaints', id: c._id }, ['admin', 'manager']);
  res.json({ ok: true });
}

async function residentComplaintAction(req, res) {
  const c = await ownComplaint(req);
  const { action, note } = req.valid.body;
  if (c.status !== 'resolved') throw badRequest('Only resolved complaints can be closed or reopened');
  c.status = action === 'close' ? 'closed' : 'in_progress';
  if (action === 'close') c.closedAt = new Date();
  c.timeline.push({ status: c.status, note: note || (action === 'close' ? 'Closed by resident' : 'Reopened by resident'), by: req.user._id, byRole: 'resident' });
  await c.save();
  res.json({ _id: c._id, status: c.status });
}

// ======================= Announcements =======================
async function listAnnouncements(req, res) {
  const filter = { $or: [{ society: req.societyId }, { scope: 'platform' }], status: 'published' };
  if (req.valid.query.q) filter.title = new RegExp(escapeRegex(req.valid.query.q), 'i');
  res.json(await pagedFind(Announcement, filter, req.valid.query, { select: '-attachments', populate: { path: 'createdBy', select: 'name' } }));
}

async function getAnnouncement(req, res) {
  const a = await Announcement.findOne({ _id: req.valid.params.id, $or: [{ society: req.societyId }, { scope: 'platform' }], status: 'published' }).populate('attachments').populate('createdBy', 'name').lean();
  if (!a) throw notFound('Notice');
  res.json({ ...a, attachments: presentMedia(a.attachments) });
}

// ======================= Community =======================
function presentPost(p, userId) {
  return {
    _id: p._id,
    body: p.body,
    official: p.official,
    media: presentMedia(p.media),
    author: p.author ? { _id: p.author._id, name: p.author.name || 'Resident' } : null,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    likedByMe: (p.likes || []).some((id) => String(id) === String(userId)),
    mine: String(p.author?._id) === String(userId),
    createdAt: p.createdAt,
  };
}

async function feed(req, res) {
  const page = await pagedFind(CommunityPost, { society: req.societyId, status: 'published' }, req.valid.query, { populate: [{ path: 'author', select: 'name' }, { path: 'media' }] });
  res.json({ ...page, items: page.items.map((p) => presentPost(p, req.user._id)) });
}

async function createPost(req, res) {
  const media = await claimMedia(req.valid.body.media, { owner: req.user._id, purpose: 'post' });
  const post = await CommunityPost.create({ society: req.societyId, author: req.user._id, body: req.valid.body.body, media });
  await post.populate([{ path: 'author', select: 'name' }, { path: 'media' }]);
  res.status(201).json(presentPost(post.toObject(), req.user._id));
}

async function visiblePost(req) {
  const post = await CommunityPost.findOne({ _id: req.valid.params.id, society: req.societyId, status: 'published' });
  if (!post) throw notFound('Post');
  return post;
}

async function getPost(req, res) {
  const post = await CommunityPost.findOne({ _id: req.valid.params.id, society: req.societyId, status: 'published' }).populate('author', 'name').populate('media').lean();
  if (!post) throw notFound('Post');
  const comments = await Comment.find({ post: post._id, status: 'published' }).sort({ createdAt: 1 }).limit(200).populate('author', 'name').lean();
  res.json({ ...presentPost(post, req.user._id), comments: comments.map((c) => ({ _id: c._id, body: c.body, author: { _id: c.author?._id, name: c.author?.name || 'Resident' }, mine: String(c.author?._id) === String(req.user._id), createdAt: c.createdAt })) });
}

async function toggleLike(req, res) {
  const post = await visiblePost(req);
  const liked = post.likes.some((id) => String(id) === String(req.user._id));
  const updated = await CommunityPost.findOneAndUpdate(
    { _id: post._id, likes: liked ? req.user._id : { $ne: req.user._id } },
    liked ? { $pull: { likes: req.user._id }, $inc: { likeCount: -1 } } : { $addToSet: { likes: req.user._id }, $inc: { likeCount: 1 } },
    { returnDocument: 'after' },
  );
  const doc = updated || (await CommunityPost.findById(post._id));
  res.json({ likeCount: doc.likeCount, likedByMe: doc.likes.some((id) => String(id) === String(req.user._id)) });
}

async function addComment(req, res) {
  const post = await visiblePost(req);
  const comment = await Comment.create({ society: req.societyId, post: post._id, author: req.user._id, body: req.valid.body.body });
  await CommunityPost.updateOne({ _id: post._id }, { $inc: { commentCount: 1 } });
  if (String(post.author) !== String(req.user._id)) {
    notifyUsers([post.author], { society: req.societyId, type: 'community', title: `${req.user.name || 'A neighbour'} commented on your post`, body: comment.body.slice(0, 120), route: 'PostDetail', id: post._id }).catch(() => {});
  }
  res.status(201).json({ _id: comment._id, body: comment.body, author: { _id: req.user._id, name: req.user.name }, mine: true, createdAt: comment.createdAt });
}

async function deleteOwnPost(req, res) {
  const post = await CommunityPost.findOne({ _id: req.valid.params.id, society: req.societyId, author: req.user._id });
  if (!post) throw notFound('Post');
  post.status = 'removed';
  post.moderationNote = 'Deleted by author';
  await post.save();
  res.json({ ok: true });
}

const reportPostOrComment = (targetType) => async (req, res) => {
  const Model = targetType === 'post' ? CommunityPost : Comment;
  const target = await Model.findOne({ _id: req.valid.params.id, society: req.societyId, status: 'published' });
  if (!target) throw notFound(targetType === 'post' ? 'Post' : 'Comment');
  try {
    await ContentReport.create({ society: req.societyId, targetType, targetId: target._id, reporter: req.user._id, reason: req.valid.body.reason });
  } catch (err) {
    if (err.code === 11000) throw conflict('You have already reported this');
    throw err;
  }
  if (targetType === 'post') await CommunityPost.updateOne({ _id: target._id }, { $inc: { reportCount: 1 } });
  alertStaff(req.societyId, { type: 'community', title: 'Content reported', body: req.valid.body.reason.slice(0, 120), route: 'moderation' }, ['admin', 'secretary']);
  res.status(201).json({ ok: true, message: 'Thanks — the society moderators will review it.' });
};

// ======================= Polls =======================
async function listPolls(req, res) {
  const polls = await Poll.find({ society: req.societyId, status: { $in: ['open', 'closed'] } }).sort({ createdAt: -1 }).limit(30).lean();
  const votes = await PollVote.find({ user: req.user._id, poll: { $in: polls.map((p) => p._id) } }).lean();
  const mine = Object.fromEntries(votes.map((v) => [String(v.poll), String(v.option)]));
  const now = new Date();
  res.json({
    items: polls.map((p) => {
      const open = p.status === 'open' && (!p.closesAt || p.closesAt > now);
      const voted = !!mine[String(p._id)];
      return {
        _id: p._id,
        question: p.question,
        description: p.description || null,
        result: p.result || null,
        resultPublishedAt: p.resultPublishedAt || null,
        closesAt: p.closesAt,
        closedAt: p.closedAt || null,
        open,
        myVote: mine[String(p._id)] || null,
        totalVotes: voted || !open ? p.totalVotes : undefined,
        // Results are revealed after voting or once the poll closes.
        options: p.options.map((o) => ({ _id: o._id, label: o.label, votes: voted || !open ? o.votes : undefined })),
        createdAt: p.createdAt,
      };
    }),
  });
}

async function getPollResident(req, res) {
  const p = await Poll.findOne({ _id: req.valid.params.id, society: req.societyId, status: { $in: ['open', 'closed'] } }).lean();
  if (!p) throw notFound('Vote');
  const v = await PollVote.findOne({ poll: p._id, user: req.user._id }).select('option').lean();
  const open = p.status === 'open' && (!p.closesAt || p.closesAt > new Date());
  const show = Boolean(v) || !open;
  res.json({
    _id: p._id,
    question: p.question,
    description: p.description || null,
    result: p.result || null,
    resultPublishedAt: p.resultPublishedAt || null,
    closesAt: p.closesAt,
    closedAt: p.closedAt || null,
    open,
    myVote: v ? String(v.option) : null,
    totalVotes: show ? p.totalVotes : undefined,
    options: p.options.map((o) => ({ _id: o._id, label: o.label, votes: show ? o.votes : undefined })),
    createdAt: p.createdAt,
  });
}

async function votePoll(req, res) {
  const { optionId } = req.valid.body;
  await mongoose.connection.transaction(async (session) => {
    const poll = await Poll.findOne({ _id: req.valid.params.id, society: req.societyId }).session(session);
    if (!poll) throw notFound('Poll');
    if (poll.status !== 'open' || (poll.closesAt && poll.closesAt < new Date())) throw new AppError(409, 'POLL_ENDED', 'Voting has ended.');
    if (!poll.options.some((o) => String(o._id) === optionId)) throw badRequest('Invalid option');
    try {
      await PollVote.create([{ poll: poll._id, society: req.societyId, user: req.user._id, flat: req.membership.flat, option: optionId }], { session });
    } catch (err) {
      if (err.code === 11000) throw conflict('You have already voted in this poll', 'ALREADY_VOTED');
      throw err;
    }
    await Poll.updateOne({ _id: poll._id, 'options._id': optionId }, { $inc: { 'options.$.votes': 1, totalVotes: 1 } }, { session });
  });
  const poll = await Poll.findById(req.valid.params.id).lean();
  res.json({ _id: poll._id, myVote: optionId, totalVotes: poll.totalVotes, options: poll.options });
}

// ======================= Services =======================
async function serviceCategories(req, res) {
  res.json({ items: await categoriesFor('service', req.societyId) });
}

async function createServiceRequest(req, res) {
  const { categoryId, description, preferredDate, preferredTime } = req.valid.body;
  const category = await ServiceCategory.findOne({ _id: categoryId, kind: 'service', active: true, $or: [{ society: null }, { society: req.societyId }] }).lean();
  if (!category) throw badRequest('Choose a valid service');
  const sr = await ServiceRequest.create({ society: req.societyId, user: req.user._id, membership: req.membership._id, flat: req.membership.flat, category: category._id, description, preferredDate, preferredTime, timeline: [{ status: 'requested', by: req.user._id }] });
  alertStaff(req.societyId, { type: 'service', title: `New ${category.name} request`, body: description.slice(0, 120), route: 'services', id: sr._id }, ['admin', 'manager']);
  res.status(201).json(sr);
}

async function myServiceRequests(req, res) {
  res.json(await pagedFind(ServiceRequest, { society: req.societyId, user: req.user._id }, req.valid.query, { populate: { path: 'category', select: 'name icon' } }));
}

async function cancelServiceRequest(req, res) {
  const sr = await ServiceRequest.findOne({ _id: req.valid.params.id, society: req.societyId, user: req.user._id });
  if (!sr) throw notFound('Service request');
  if (!['requested', 'accepted', 'scheduled'].includes(sr.status)) throw badRequest('This request can no longer be cancelled');
  sr.status = 'cancelled';
  sr.timeline.push({ status: 'cancelled', note: 'Cancelled by resident', by: req.user._id });
  await sr.save();
  res.json({ _id: sr._id, status: sr.status });
}

// ======================= Facilities =======================
async function listFacilities(req, res) {
  res.json({ items: await Facility.find({ society: req.societyId, active: true }).select('-bookingVersion').sort({ name: 1 }).lean() });
}

async function facilityAvailability(req, res) {
  const facility = await Facility.findOne({ _id: req.valid.params.id, society: req.societyId, active: true }).lean();
  if (!facility) throw notFound('Facility');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : istDay();
  res.json({ facility: { _id: facility._id, name: facility.name, feePaise: facility.feePaise, slotMinutes: facility.slotMinutes, requiresApproval: facility.requiresApproval, rules: facility.rules, maxAdvanceDays: facility.maxAdvanceDays }, date, slots: await availability(facility, date) });
}

async function bookFacility(req, res) {
  const booking = await createBooking({ societyId: req.societyId, membership: req.membership, user: req.user, ...req.valid.body });
  if (booking.status === 'pending') {
    alertStaff(req.societyId, { type: 'booking', title: 'Booking awaiting approval', body: `${req.user.name || 'A resident'} requested a booking on ${booking.date}.`, route: 'bookings', id: booking._id });
  }
  res.status(201).json(booking);
}

async function myBookings(req, res) {
  res.json(await pagedFind(FacilityBooking, { society: req.societyId, user: req.user._id }, { ...req.valid.query, sort: req.valid.query.sort || '-start' }, { sortable: ['start', 'createdAt'], populate: { path: 'facility', select: 'name icon' } }));
}

async function cancelBooking(req, res) {
  const paid = await FacilityBooking.exists({ _id: req.valid.params.id, society: req.societyId, user: req.user._id, 'payment.status': 'paid' });
  if (paid) throw conflict('This booking fee is paid online. Ask the society office to cancel it — they will refund you.', 'PAID_BOOKING');
  const b = await FacilityBooking.findOneAndUpdate(
    { _id: req.valid.params.id, society: req.societyId, user: req.user._id, status: { $in: ['pending', 'confirmed'] }, start: { $gt: new Date() }, 'payment.status': { $nin: ['paid'] } },
    { status: 'cancelled', cancelledAt: new Date() },
    { returnDocument: 'after' },
  );
  if (!b) throw badRequest('This booking cannot be cancelled');
  res.json({ _id: b._id, status: b.status });
}

// ======================= Invoices & payments =======================
async function myInvoices(req, res) {
  const filter = { society: req.societyId, flat: req.membership.flat, active: true };
  if (req.valid.query.status === 'open') filter.status = { $in: ['unpaid', 'partially_paid'] };
  else if (req.valid.query.status) filter.status = req.valid.query.status;
  const page = await pagedFind(MaintenanceInvoice, filter, { ...req.valid.query, sort: req.valid.query.sort || '-period' }, { sortable: ['period', 'dueDate', 'createdAt'], defaultSort: '-period' });
  const dues = await flatOutstanding(req.membership.flat);
  res.json({ ...page, items: page.items.map((i) => ({ ...i, balancePaise: i.totalPaise - i.paidPaise, overdue: ['unpaid', 'partially_paid'].includes(i.status) && new Date(i.dueDate) < new Date() })), dues });
}

async function getInvoice(req, res) {
  const inv = await MaintenanceInvoice.findOne({ _id: req.valid.params.id, society: req.societyId, flat: req.membership.flat }).populate('flat', 'number').populate('building', 'name').lean({ virtuals: true });
  if (!inv) throw notFound('Invoice');
  const payments = await Payment.find({ invoice: inv._id, status: { $in: ['captured', 'partially_refunded', 'refunded', 'reversed'] } }).select('amountPaise method channel status paidOn receipt providerPaymentId').lean();
  const society = await Society.findById(req.societyId).select('name payments').lean();
  res.json({ ...inv, balancePaise: inv.status === 'cancelled' ? 0 : inv.totalPaise - inv.paidPaise, overdue: ['unpaid', 'partially_paid'].includes(inv.status) && inv.dueDate < new Date(), payments, onlinePayment: paymentAvailability(society) });
}

async function startPayment(req, res) {
  res.status(201).json(await initiateOnlinePayment({ user: req.user, membership: req.membership, invoiceId: req.valid.params.id }));
}

async function confirmPayment(req, res) {
  const { orderId, paymentId, signature } = req.valid.body;
  const payment = await confirmCheckout({ user: req.user, orderId, providerPaymentId: paymentId, signature });
  res.json({ _id: payment._id, status: payment.status, receipt: payment.receipt, amountPaise: payment.amountPaise });
}

async function paymentStatus(req, res) {
  const p = await Payment.findOne({ _id: req.valid.params.id, society: req.societyId, flat: req.membership.flat }).select('status amountPaise receipt invoice failureReason paidOn').lean();
  if (!p) throw notFound('Payment');
  res.json(p);
}

async function myPayments(req, res) {
  const filter = { society: req.societyId, flat: req.membership.flat, status: { $in: ['captured', 'partially_refunded', 'refunded', 'reversed', 'failed'] } };
  res.json(await pagedFind(Payment, filter, req.valid.query, { select: 'amountPaise refundedPaise status channel method providerPaymentId paidOn createdAt receipt invoice', populate: [{ path: 'receipt', select: 'receiptNumber' }, { path: 'invoice', select: 'invoiceNumber period' }] }));
}

async function ownReceipt(req) {
  const r = await Receipt.findOne({ _id: req.valid.params.id, society: req.societyId, flat: req.membership.flat }).populate('invoice', 'invoiceNumber period').lean();
  if (!r) throw notFound('Receipt');
  return r;
}

async function getReceipt(req, res) {
  const r = await ownReceipt(req);
  const payment = await Payment.findById(r.payment).select('status providerPaymentId channel method refundedPaise').lean();
  const society = await Society.findById(req.societyId).select('name addressLine area city pincode').lean();
  const flat = await Flat.findById(r.flat).populate('building', 'name').select('number building').lean();
  res.json({ ...r, payment, society, flat: { number: flat?.number, building: flat?.building?.name } });
}

async function receiptPdf(req, res) {
  const r = await ownReceipt(req);
  const [society, flat, payment] = await Promise.all([Society.findById(req.societyId).lean(), Flat.findById(r.flat).populate('building', 'name').lean(), Payment.findById(r.payment).lean()]);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${r.receiptNumber.replace(/[^\w-]/g, '_')}.pdf"`);
  receiptToPdf({ receipt: r, society, invoice: r.invoice, flat, payment }).pipe(res);
}

// ======================= Notifications =======================
async function listNotifications(req, res) {
  const page = await pagedFind(Notification, { user: req.user._id }, req.valid.query, { select: '-pushStatus' });
  res.json({ ...page, unread: await Notification.countDocuments({ user: req.user._id, readAt: null }) });
}

async function markNotificationRead(req, res) {
  await Notification.updateOne({ _id: req.valid.params.id, user: req.user._id, readAt: null }, { readAt: new Date() });
  res.json({ ok: true });
}

async function markAllRead(req, res) {
  const r = await Notification.updateMany({ user: req.user._id, readAt: null }, { readAt: new Date() });
  res.json({ ok: true, updated: r.modifiedCount });
}

function readBearer(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/** Verifies the access token AND that its session is still live and the user is not disabled. Gate sessions are refused. */
async function authenticate(req, _res, next) {
  await resolveSession(req);
  if (req.client === 'gate') throw forbidden('Gate staff accounts can only use the gate screens of the app.', 'GATE_ACCOUNT');
  // Delivery partners (skills/delivery-partners) only reach their own screens, their account and notifications.
  if (req.user?.accountType === 'delivery' && !DELIVERY_ALLOWED.test(req.originalUrl)) throw forbidden('Delivery partner accounts can only use the delivery screens of the app.', 'DELIVERY_ACCOUNT');
  next();
}
const DELIVERY_ALLOWED = /^\/api\/v1\/(me(\/|\?|$)|notifications|push-tokens|delivery\/|auth\/|banners)/;

/** Like authenticate, but also admits gate sessions (sign-out, password change, /gate routes). */
async function authenticateAny(req, _res, next) {
  await resolveSession(req);
  next();
}

async function resolveSession(req) {
  const token = readBearer(req);
  if (!token) throw unauthorized();
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: 'addaapp', clockTolerance: 30 });
  } catch (err) {
    throw unauthorized(err.name === 'TokenExpiredError' ? 'Access token expired' : 'Invalid access token', err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID');
  }
  if (payload.typ !== 'access' || !isObjectId(payload.sid) || !isObjectId(payload.sub)) throw unauthorized('Invalid access token', 'TOKEN_INVALID');
  const [session, user] = await Promise.all([UserSession.findById(payload.sid).lean(), User.findById(payload.sub)]);
  if (!session || session.revokedAt || session.expiresAt < new Date() || String(session.user) !== payload.sub) {
    throw unauthorized('Session has ended. Please sign in again.', 'SESSION_INVALID');
  }
  if (!user || user.status === 'disabled') throw unauthorized('This account has been disabled.', 'ACCOUNT_DISABLED');
  req.user = user;
  req.session = session;
  req.client = session.client;
}

async function optionalAuth(req, res, next) {
  if (!readBearer(req)) return next();
  return authenticate(req, res, next);
}

/**
 * Master Admin permissions. Each area has "view" (see the page) and, unless view-only, "manage" (use its buttons).
 * "manage" always includes "view". The platform owner (super_admin) has every permission; sub-admins only what the
 * owner ticked. Sub-admin management itself is owner-only and is never grantable.
 */
const PLATFORM_PERMISSIONS = [
  { area: 'dashboard', label: 'Dashboard', viewOnly: true, view: 'See platform totals and insights' },
  { area: 'applications', label: 'Society applications', view: 'See applications', manage: 'Approve, reject, mark under review (not ones they added)' },
  { area: 'onboarding', label: 'Add societies', view: 'See the societies they added and their status', manage: 'Add a new society (property details, layout plan) — sent for approval' },
  { area: 'visits', label: 'Partner visits', view: 'See every partner’s society visits (where, when, outcome, note)', manage: 'Assign visits to partners (society name, address, map spot), edit or cancel them' },
  { area: 'societies', label: 'Societies', view: 'See societies and open their workspace (read only)', manage: 'Suspend / reactivate, payments, add society admins, act inside a society' },
  { area: 'members', label: 'Members directory', view: 'See members and profiles (masked)', manage: 'Reveal details, set password, sign out, change mobile, move membership' },
  { area: 'accounts', label: 'Accounts', view: 'See all accounts', manage: 'Enable / disable accounts' },
  { area: 'vendors', label: 'Vendors & KYC', view: 'See vendors, KYC (masked) and their rates', manage: 'Add vendors, enter KYC + documents, reject KYC, reveal KYC details (rates, KYC approval and Cashfree stay with the owner)' },
  { area: 'service_bookings', label: 'Service bookings', viewOnly: true, view: 'See service bookings and settlement' },
  { area: 'orders', label: 'Product orders', viewOnly: true, view: 'See product orders, delivery status and settlement' },
  { area: 'earnings', label: 'Earnings', viewOnly: true, view: 'See NIVASA commission earnings and vendor earnings' },
  { area: 'listings', label: 'Listings moderation', view: 'See listings', manage: 'Approve, reject, remove listings' },
  { area: 'ads', label: 'Ads (boosts)', view: 'See boost requests', manage: 'Approve / reject boosts' },
  { area: 'reports', label: 'Content reports', viewOnly: true, view: 'See reported content' },
  { area: 'payments', label: 'Payments monitor', viewOnly: true, view: 'See payments' },
  { area: 'audit', label: 'Audit log', viewOnly: true, view: 'See the audit log' },
  { area: 'categories', label: 'Categories', view: 'See categories', manage: 'Add, edit, delete categories' },
  { area: 'announcements', label: 'Platform notices', view: 'See notices', manage: 'Publish and archive notices' },
  { area: 'settings', label: 'Settings', view: 'See settings', manage: 'Change settings (approvals, ad durations, support contacts)' },
  { area: 'banners', label: 'App banners', view: 'See the member and vendor dashboard banners', manage: 'Upload, order, turn on / off and delete banners' },
];
const PLATFORM_PERMISSION_KEYS = new Set(PLATFORM_PERMISSIONS.flatMap((p) => (p.viewOnly ? [`${p.area}.view`] : [`${p.area}.view`, `${p.area}.manage`])));

/** Unique, known permissions; every "x.manage" also grants "x.view". Sorted in catalogue order. */
function normalizePlatformPermissions(list) {
  const set = new Set();
  for (const p of list || []) {
    if (!PLATFORM_PERMISSION_KEYS.has(p)) continue;
    set.add(p);
    if (p.endsWith('.manage')) set.add(p.replace(/\.manage$/, '.view'));
  }
  return [...PLATFORM_PERMISSION_KEYS].filter((k) => set.has(k));
}

const isPlatformAdmin = (user) => user?.platformRole === 'super_admin' || user?.platformRole === 'sub_admin';
const platformAllows = (user, perm) => user?.platformRole === 'super_admin' || (user?.platformRole === 'sub_admin' && normalizePlatformPermissions(user.platformPermissions).includes(perm));

/** Any Master Admin user (owner or sub-admin) signed in through a panel. Per-route permissions follow (`can`). */
function requireSuperAdmin(req, _res, next) {
  if (!isPlatformAdmin(req.user) || req.client !== 'panel') throw forbidden('Super admin access required');
  req.actorRole = req.user.platformRole;
  next();
}

/** Owner-only routes (sub-admin management). */
function requireOwner(req, _res, next) {
  if (req.user?.platformRole !== 'super_admin') throw forbidden('Only the platform owner can do this.', 'OWNER_ONLY');
  next();
}

/** Route guard: the caller must hold this Master Admin permission. */
const requirePlatformPerm = (perm) => (req, _res, next) => {
  if (!platformAllows(req.user, perm)) throw forbidden("You don't have permission for this. Ask the platform owner.", 'PERMISSION_DENIED');
  next();
};

/**
 * Resolves the resident's society context from an APPROVED membership owned by the caller.
 * The X-Society-Id header only selects among the caller's own memberships; it never grants access.
 */
async function requireMembership(req, _res, next) {
  if (req.user.accountType === 'vendor') throw forbidden('Vendor accounts have no society access.', 'VENDOR_NO_SOCIETY');
  const requested = req.get('x-society-id');
  const filter = { user: req.user._id, status: 'approved' };
  if (requested) {
    if (!isObjectId(requested)) throw forbidden('Invalid society context', 'MEMBERSHIP_REQUIRED');
    filter.society = requested;
  }
  const memberships = await SocietyMembership.find(filter).sort({ decidedAt: -1 }).limit(2).populate('society', 'name status code city').lean();
  if (!memberships.length) {
    const pending = await SocietyMembership.exists({ user: req.user._id, status: 'pending' });
    throw forbidden(pending ? 'Your membership is awaiting approval by the society.' : 'Join a society to use this feature.', pending ? 'MEMBERSHIP_PENDING' : 'MEMBERSHIP_REQUIRED');
  }
  const membership = memberships[0];
  if (membership.society?.status !== 'active') throw forbidden('This society is currently suspended.', 'SOCIETY_SUSPENDED');
  req.membership = membership;
  req.societyId = membership.society._id;
  req.actorRole = 'resident';
  next();
}

const STAFF_PERMISSIONS = {
  admin: ['*'],
  secretary: ['society.read', 'members', 'members.read', 'community', 'complaints', 'facilities', 'services', 'announcements', 'listings', 'reports', 'finance.read', 'audit', 'gate'],
  treasurer: ['society.read', 'finance', 'finance.read', 'reports', 'members.read', 'audit'],
  manager: ['society.read', 'complaints', 'facilities', 'services', 'community', 'members.read', 'listings', 'gate'],
  committee: ['society.read', 'members.read', 'announcements', 'finance.read', 'reports'],
};

const hasPermission = (role, perm) => {
  const perms = STAFF_PERMISSIONS[role] || [];
  return perms.includes('*') || perms.includes(perm) || (perm.endsWith('.read') && perms.includes(perm.replace(/\.read$/, '')));
};

/** Society Admin / staff guard. Society context comes from the caller's own active staff assignment. */
function requireStaff(permission = 'society.read') {
  return async (req, _res, next) => {
    // Platform owner acting on a society: context was set (and authorised) by loadPlatformSociety.
    if (req.platformSociety === true && isPlatformAdmin(req.user)) return next();
    if (req.user.accountType === 'vendor') throw forbidden('Vendor accounts have no society access.', 'VENDOR_NO_SOCIETY');
    if (req.client !== 'panel') throw forbidden('Use the SocialPanel to access management features');
    const requested = req.get('x-society-id');
    // Gateman records never open the panel (they sign in only in the app).
    const filter = { user: req.user._id, status: 'active', role: { $ne: 'gateman' } };
    if (requested) {
      if (!isObjectId(requested)) throw forbidden('Invalid society context');
      filter.society = requested;
    }
    const staff = await SocietyStaff.find(filter).limit(2).lean();
    if (!staff.length) throw forbidden('You are not a manager of this society');
    if (staff.length > 1 && !requested) throw forbidden('Select a society first (X-Society-Id)', 'SOCIETY_CONTEXT_REQUIRED');
    const assignment = staff[0];
    const society = await Society.findById(assignment.society).lean();
    if (!society) throw forbidden('Society not found');
    if (society.status !== 'active' && !permission.endsWith('.read') && permission !== 'society.read') {
      throw forbidden('This society is suspended. Contact the platform administrator.', 'SOCIETY_SUSPENDED');
    }
    if (!hasPermission(assignment.role, permission)) throw forbidden(`Your role (${assignment.role}) cannot perform this action`);
    req.staff = assignment;
    req.society = society;
    req.societyId = society._id;
    req.actorRole = `society_${assignment.role}`;
    next();
  };
}

/** Validate body/query/params with zod. Parsed values land on req.valid.{body,query,params}. */
const validate = (schemas) => (req, _res, next) => {
  req.valid = req.valid || {};
  for (const key of ['params', 'query', 'body']) {
    if (schemas[key]) req.valid[key] = schemas[key].parse(req[key] ?? {});
  }
  next();
};

const limiter = (windowMs, limit, message, keyGenerator) =>
  rateLimit({
    windowMs,
    limit: env.isTest ? 10_000 : limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator,
    handler: (_req, res) => res.status(429).json({ error: { code: 'TOO_MANY_REQUESTS', message } }),
  });

const globalLimiter = limiter(60_000, 300, 'Too many requests. Slow down and try again.');
const otpLimiter = limiter(15 * 60_000, 8, 'Too many verification requests. Try again later.');
const loginLimiter = limiter(15 * 60_000, env.LOGIN_RATE_LIMIT, 'Too many sign-in attempts. Try again later.');
// Token refresh is routine background traffic — keep it off the sign-in allowance.
const refreshLimiter = limiter(15 * 60_000, 600, 'Too many session refreshes. Try again later.');
const publicFormLimiter = limiter(60 * 60_000, env.PUBLIC_FORM_RATE_LIMIT, 'Too many submissions from this network. Try again later.');
// Address search: typing with a 400 ms debounce stays well inside this; Nominatim also asks for gentle use.
const geocodeLimiter = limiter(60_000, 30, 'Too many address searches. Wait a moment and try again.');
/**
 * /uploads can be rejected before the file is read (expired token → 401, rate limit → 429, too large → 400).
 * If we answer and close while a phone is still sending a multi-MB photo, Android reports a broken connection
 * ("Network request failed") instead of our error, so the app can't refresh the session and retry. Read and
 * discard the rest of the body first (bounded in size and time), then send the response.
 */
const DRAIN_MAX_BYTES = 12 * 1024 * 1024;
function drainUnreadBody(req, res, next) {
  const end = res.end.bind(res);
  res.end = (...args) => {
    if (req.complete || req.readableEnded || req.destroyed) return end(...args);
    let done = false;
    let seen = 0;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      end(...args);
    };
    const timer = setTimeout(finish, 15_000);
    req.on('data', (chunk) => {
      seen += chunk.length;
      if (seen > DRAIN_MAX_BYTES) {
        finish();
        req.destroy();
      }
    });
    req.on('end', finish);
    req.on('error', finish);
    req.resume();
    return res;
  };
  next();
}

const uploadLimiter = limiter(60 * 60_000, 120, 'Upload limit reached. Try again later.', (req) => (req.user ? String(req.user._id) : ipKeyGenerator(req.ip)));

function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` } });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let status = 500;
  let body = { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' };

  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.message, details: err.details };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      code: 'VALIDATION_ERROR',
      message: err.issues[0] ? `${err.issues[0].path.join('.') || 'input'}: ${err.issues[0].message}` : 'Invalid input',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    body = { code: 'VALIDATION_ERROR', message: Object.values(err.errors)[0]?.message || 'Invalid input' };
  } else if (err instanceof mongoose.Error.CastError) {
    status = 400;
    body = { code: 'BAD_REQUEST', message: `Invalid ${err.path}` };
  } else if (err?.code === 11000) {
    status = 409;
    body = { code: 'DUPLICATE', message: 'A record with these details already exists.', details: { fields: Object.keys(err.keyPattern || {}) } };
  } else if (err instanceof multer.MulterError) {
    status = 400;
    body = { code: 'UPLOAD_REJECTED', message: err.code === 'LIMIT_FILE_SIZE' ? `File too large (max ${/\/banners\/uploads$/.test(req.path) ? Math.max(env.MAX_UPLOAD_MB, BANNER_VIDEO_MAX_MB) : env.MAX_UPLOAD_MB} MB)` : err.message };
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    body = { code: 'BAD_JSON', message: 'Malformed JSON body' };
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    body = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' };
  }

  if (status >= 500 && !(err instanceof AppError)) logger.error({ err: { message: err.message, stack: err.stack }, path: req.path, method: req.method }, 'Unhandled error');
  else if (status >= 500) logger.warn({ code: body.code, path: req.path }, 'Service unavailable');
  else logger.debug({ code: body.code, path: req.path }, 'Request rejected');
  res.status(status).json({ error: body });
}

const objectId = z.string().refine(isObjectId, 'Invalid id');
/** Update (PATCH) schema: every field optional and WITHOUT create-time defaults, so an update only touches the fields the client sent. */const patchOf = (schema) => z.object(Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? v.removeDefault() : v).optional()])));
const idParam = z.object({ id: objectId });
const phone = z.string().transform((v, ctx) => {
  const n = normalizePhone(v);
  if (!n) ctx.addIssue({ code: 'custom', message: 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)' });
  return n;
});
/** Organisation contact number: a mobile OR a landline with STD code (10 digits, e.g. 3322345678); +91 / leading 0 allowed. */
const contactPhone = z.string().transform((v, ctx) => {
  const digits = String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (!/^[2-9]\d{9}$/.test(digits)) ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit phone number: a mobile number, or a landline with its STD code (e.g. 033 2234 5678)' });
  return digits;
});
const text = (max, min = 1) => z.string().trim().min(min).max(max);
const optText = (max) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));
/** A map location from a client: lat −90…90, lng −180…180, optional label (e.g. the searched address). */
const geoInput = z
  .object({
    lat: z.number({ error: 'Latitude must be a number' }).min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'),
    lng: z.number({ error: 'Longitude must be a number' }).min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'),
    label: optText(200),
  })
  .strict();
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);
const paise = z.number().int('Amount must be in whole paise').min(0).max(10_000_000_00);
const positivePaise = paise.refine((v) => v > 0, 'Amount must be greater than zero');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const mediaIds = z.array(objectId).max(6).optional().default([]);
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.string().max(40).optional(),
  q: z.string().trim().max(100).optional(),
  status: z.string().max(40).optional(),
});

// ---------- auth ----------
const otpRequest = z.object({ phone });
const otpVerify = z.object({ phone, challengeId: objectId, code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'), deviceName: optText(120) });
const refresh = z.object({ refreshToken: z.string().min(20).max(200) });
const adminLogin = z.object({ email, password: z.string().min(1).max(200) });
const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(10).max(200) });
const residentRegisterBody = z.object({ phone, email, name: text(120, 2), password: z.string().min(10).max(200), accountType: z.enum(['member', 'vendor']).default('member'), deviceName: optText(120), shopName: text(80, 2).optional(), location: geoInput.optional() });
// Members and vendors sign in with email + password. `phone` is still accepted for app builds released before email sign-in.
const residentLoginBody = z
  .object({ email: email.optional(), phone: phone.optional(), password: z.string().min(1).max(200), deviceName: optText(120), accountType: z.enum(['member', 'vendor', 'delivery']).optional() })
  .refine((v) => v.email || v.phone, { message: 'Enter your email address', path: ['email'] });
const gateLoginBody = z.object({ email, password: z.string().min(1).max(200), deviceName: optText(120) });
const geocodeQuery = z.object({ q: z.string().trim().min(3, 'Type at least 3 characters to search').max(120, 'Search text is too long') });
const geocodeReverseQuery = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) });
const passwordSetup = z.object({ token: z.string().min(20).max(200), password: z.string().min(10).max(200) });
const passwordResetRequest = z.object({ email });
const updateMe = z.object({ name: text(120, 2).optional(), email: email.optional(), city: optText(80), settings: z.object({ pushEnabled: z.boolean() }).partial().optional() }).strict();
const pushToken = z.object({ token: z.string().regex(/^(ExponentPushToken|ExpoPushToken)\[.+\]$/, 'Invalid Expo push token'), platform: z.enum(['android', 'ios', 'web']).default('android') });

// ---------- public ----------
const propertyDetailsBody = z
  .object({
    propertyType: z.enum(['building', 'plot']),
    registrationStatus: z.enum(['registered', 'unregistered']),
    totalBuildings: z.number().int().min(1).max(1000).optional(),
    totalFloors: z.number().int().min(1).max(200).optional(),
    chiefPromoter: z.object({ name: text(120, 2), phone }),
    builder: z.object({ name: optText(160), phone: phone.optional().or(z.literal('').transform(() => undefined)) }).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.propertyType === 'building') {
      if (!d.totalBuildings) ctx.addIssue({ code: 'custom', path: ['totalBuildings'], message: 'Enter the number of buildings' });
      if (!d.totalFloors) ctx.addIssue({ code: 'custom', path: ['totalFloors'], message: 'Enter the number of floors' });
    }
    if (d.builder?.phone && !d.builder?.name) ctx.addIssue({ code: 'custom', path: ['builder', 'name'], message: 'Enter the builder / developer name' });
  })
  // A plot layout has no buildings or floors.
  .transform((d) => (d.propertyType === 'plot' ? { ...d, totalBuildings: undefined, totalFloors: undefined } : d));
const registration = z.object({
  societyName: text(160, 3),
  addressLine: text(300, 5),
  area: optText(120),
  city: text(80, 2),
  state: text(80, 2),
  pincode: z.string().regex(/^\d{6}$/, 'Enter a 6-digit PIN code'),
  phone: contactPhone,
  email,
  totalUnits: z.number().int().min(1).max(100000).optional(),
  representative: z.object({ name: text(120, 2), designation: optText(80), phone, email }),
  propertyDetails: propertyDetailsBody.optional(),
  layoutPlan: objectId.optional(),
  documents: mediaIds,
  location: geoInput.optional(),
  submit: z.boolean().default(true),
});
/** Partner / owner "Add society" (always submitted for approval): the property facts, layout plan and location are required. */
const SOCIETY_PHOTOS_MAX = 4;
const platformRegistration = registration
  .omit({ submit: true })
  .extend({ totalUnits: z.number().int().min(1).max(100000), propertyDetails: propertyDetailsBody, layoutPlan: objectId, location: geoInput, photos: z.array(objectId, { error: 'Add at least one photo of the society' }).min(1, 'Add at least one photo of the society').max(SOCIETY_PHOTOS_MAX, `Add at most ${SOCIETY_PHOTOS_MAX} society photos`) })
  .strict();
const registrationStatus = z.object({ referenceCode: z.string().trim().toUpperCase().min(6).max(30), accessKey: z.string().trim().min(8).max(100) });
const registrationActivate = registrationStatus.extend({ password: z.string().min(10).max(200) });
const registrationUpdate = patchOf(registration).extend({ referenceCode: z.string().trim().toUpperCase(), accessKey: z.string().min(8).max(100), submit: z.boolean().default(false), location: geoInput.nullable().optional() });
const societySearch = z.object({ q: z.string().trim().max(100).optional(), city: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).optional() });

// ---------- membership ----------
const membershipRequest = z.object({ societyId: objectId, buildingId: objectId, flatNumber: z.string().trim().min(1).max(20), residentType: z.enum(['owner', 'tenant', 'family']), name: text(120, 2).optional(), note: optText(500) });
const decision = z.object({ reason: optText(500) });
const requiredReason = z.object({ reason: text(500, 3) });

// ---------- complaints / services ----------
const complaintCreate = z.object({ categoryId: objectId, title: text(140, 4), description: text(4000, 10), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'), media: mediaIds });
const complaintComment = z.object({ note: text(2000, 2) });
const complaintResidentAction = z.object({ action: z.enum(['close', 'reopen']), note: optText(1000) });
const complaintStatus = z.object({ status: z.enum(['assigned', 'in_progress', 'resolved', 'closed', 'rejected']), note: optText(2000) });
const complaintAssign = z.object({ assigneeType: z.enum(['staff', 'vendor']), assigneeName: text(120, 2), assigneePhone: phone.optional(), note: optText(1000) });
const serviceRequestCreate = z.object({ categoryId: objectId, description: text(2000, 5), preferredDate: date.optional(), preferredTime: optText(40) });
const serviceRequestUpdate = z.object({ status: z.enum(['accepted', 'scheduled', 'completed', 'cancelled', 'rejected']), note: optText(500), scheduledFor: z.string().datetime({ offset: true }).optional(), assigneeName: optText(120) });

// ---------- community ----------
const postCreate = z.object({ body: text(4000, 2), media: mediaIds });
const commentCreate = z.object({ body: text(2000, 1) });
const reportCreate = z.object({ reason: text(500, 3) });
const pollCloseTime = z
  .string()
  .datetime({ offset: true })
  .refine((v) => new Date(v).getTime() > Date.now() + 4 * 60_000, 'Voting must stay open for at least 5 minutes')
  .refine((v) => new Date(v).getTime() < Date.now() + 366 * 86400_000, 'Voting can stay open for up to a year');
const pollCreate = z.object({ question: text(300, 5), description: optText(2000), options: z.array(text(120)).min(2).max(8), closesAt: pollCloseTime.optional() });
const pollResult = z.object({ result: text(2000, 3) }).strict();
const pollVote = z.object({ optionId: objectId });
const announcementCreate = z.object({ title: text(160, 3), body: text(8000, 5), category: z.enum(['general', 'maintenance', 'meeting', 'event', 'finance', 'security', 'emergency']).default('general'), important: z.boolean().default(false), eventDate: z.string().datetime({ offset: true }).optional(), attachments: mediaIds });
const moderation = z.object({ action: z.enum(['hide', 'remove', 'restore']), note: optText(500) });

// ---------- listings ----------
const listingContact = { contactName: optText(120), contactPhone: phone, whatsappAvailable: z.boolean().default(true) };
const propertyCreate = z.object({
  listingType: z.enum(['sale', 'rent']),
  propertyType: z.enum(['apartment', 'house', 'plot', 'commercial', 'room']),
  title: text(140, 5),
  description: optText(5000),
  pricePaise: positivePaise,
  areaSqft: z.number().min(0).max(10_000_000).optional(),
  bedrooms: z.number().int().min(0).max(50).optional(),
  bathrooms: z.number().int().min(0).max(50).optional(),
  furnishing: z.enum(['unfurnished', 'semi_furnished', 'furnished']).optional(),
  amenities: z.array(text(60)).max(20).optional(),
  locality: optText(120),
  city: text(80, 2),
  address: optText(300),
  photos: mediaIds,
  ...listingContact,
});
const propertyUpdate = patchOf(propertyCreate).extend({ availability: z.enum(['available', 'sold', 'rented', 'inactive']).optional() });
const propertyQuery = pageQuery.extend({
  listingType: z.enum(['sale', 'rent']).optional(),
  propertyType: z.enum(['apartment', 'house', 'plot', 'commercial', 'room']).optional(),
  city: z.string().trim().max(80).optional(),
  locality: z.string().trim().max(120).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  bedrooms: z.coerce.number().int().min(0).optional(),
});
const marketplaceCreate = z.object({
  categoryId: objectId,
  title: text(140, 3),
  description: optText(3000),
  pricePaise: paise,
  negotiable: z.boolean().default(false),
  condition: z.enum(['new', 'like_new', 'good', 'fair']).default('good'),
  locality: optText(120),
  city: optText(80),
  photos: mediaIds,
  visibility: z.enum(['public', 'society']).default('public'),
  ...listingContact,
});
const marketplaceUpdate = patchOf(marketplaceCreate).extend({ status: z.enum(['active', 'sold', 'inactive']).optional() });
const marketplaceQuery = pageQuery.extend({ categoryId: objectId.optional(), city: z.string().trim().max(80).optional(), minPrice: z.coerce.number().int().min(0).optional(), maxPrice: z.coerce.number().int().min(0).optional() });
const listingModeration = z.object({ decision: z.enum(['approved', 'rejected', 'removed']), note: optText(500) });
const OFFER_MAX_PAISE = 10_00_000_00; // ₹10,00,000
const offerFields = {
  categoryId: objectId,
  title: text(140, 5),
  description: optText(3000),
  priceType: z.enum(OFFER_PRICE_TYPES),
  pricePaise: paise.max(OFFER_MAX_PAISE, 'Price is too high').optional().nullable(),
  experienceYears: z.number().int().min(0).max(60).optional().nullable(),
  serviceArea: optText(200),
  city: text(80, 2),
  availabilityNote: optText(120),
  photos: mediaIds,
  ...listingContact,
};
/** A price is required unless the provider quotes on request. */
const offerPriceRule = (v, ctx) => {
  if (v.priceType && v.priceType !== 'on_quote' && !(v.pricePaise > 0)) ctx.addIssue({ code: 'custom', path: ['pricePaise'], message: 'Enter a price, or choose "Price on request"' });
};
const offerCreate = z.object(offerFields).strict().superRefine(offerPriceRule);
const offerUpdate = patchOf(z.object(offerFields)).extend({ status: z.enum(['active', 'paused']).optional() }).strict();
const offerQuery = pageQuery
  .extend({
    categoryId: objectId.optional(),
    city: z.string().trim().max(80).optional(),
    mySociety: z.enum(['true', 'false']).optional(),
    // Near me: lat + lng (+ radiusKm 1–100, default 10) → only services inside the radius, nearest first, with distanceKm.
    lat: z.coerce.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90').optional(),
    lng: z.coerce.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180').optional(),
    radiusKm: z.coerce.number().min(1, 'Radius must be 1 to 100 km').max(100, 'Radius must be 1 to 100 km').optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.lat === undefined) !== (v.lng === undefined)) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Send both lat and lng' });
    if (v.lat === undefined && (v.radiusKm !== undefined || v.sort === 'nearest')) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Near me needs lat and lng' });
  });

// ---------- facilities ----------
const facilityUpsert = z.object({
  name: text(80, 2),
  description: optText(1000),
  icon: optText(60),
  feePaise: paise.default(0),
  capacity: z.number().int().min(0).max(100000).optional(),
  openTime: hhmm.default('06:00'),
  closeTime: hhmm.default('22:00'),
  slotMinutes: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(120), z.literal(180), z.literal(240)]).default(60),
  maxAdvanceDays: z.number().int().min(1).max(365).default(30),
  requiresApproval: z.boolean().default(false),
  rules: optText(2000),
  active: z.boolean().default(true),
});
const bookingCreate = z.object({ facilityId: objectId, date, startTime: hhmm, endTime: hhmm.optional(), purpose: optText(300) });
const bookingDecision = z.object({ decision: z.enum(['confirmed', 'rejected']), reason: optText(300) });

// ---------- society setup ----------
const societyProfile = z.object({
  name: text(160, 3).optional(),
  addressLine: optText(300),
  area: optText(120),
  city: optText(80),
  state: optText(80),
  pincode: z.string().regex(/^\d{6}$/).optional(),
  phone: contactPhone.optional(),
  email: email.optional(),
  description: optText(2000),
  settings: z.object({ listingsRequireApproval: z.boolean(), bookingsRequireApproval: z.boolean() }).partial().optional(),
  // null clears / removes.
  location: geoInput.nullable().optional(),
  logoId: objectId.nullable().optional(),
});
const billingSettings = z.object({
  defaultAmountPaise: paise.optional(),
  dueDayOfMonth: z.number().int().min(1).max(28).optional(),
  lateFeePaise: paise.optional(),
  autoGenerate: z.boolean().optional(),
  generateOnDay: z.number().int().min(1).max(28).optional(),
  invoicePrefix: z.string().trim().regex(/^[A-Z0-9-]{1,10}$/, 'Prefix: up to 10 capital letters, digits or dashes').optional(),
});
const openingBalance = z.object({ amountPaise: z.number().int(), asOf: date, account: z.enum(['bank', 'cash']).default('bank') });
const buildingUpsert = z.object({ name: text(80, 1), floors: z.number().int().min(0).max(200).default(0), description: optText(300), active: z.boolean().default(true) });
const flatUpsert = z.object({
  buildingId: objectId,
  number: z.string().trim().min(1).max(20),
  floor: z.number().int().min(-5).max(200).optional(),
  areaSqft: z.number().min(0).max(1_000_000).optional(),
  category: optText(40),
  maintenanceAmountPaise: paise.optional().nullable(),
  active: z.boolean().default(true),
});
const flatBulk = z.object({
  buildingId: objectId,
  fromFloor: z.number().int().min(-5).max(200),
  toFloor: z.number().int().min(-5).max(200),
  unitsPerFloor: z.number().int().min(1).max(50),
  pattern: z.enum(['{building}-{floor}{unit}', '{floor}{unit}', '{building}{floor}{unit}']).default('{building}-{floor}{unit}'),
  areaSqft: z.number().min(0).optional(),
  category: optText(40),
});
const staffInvite = z.object({ name: text(120, 2), email, phone: phone.optional(), role: z.enum(['admin', 'treasurer', 'secretary', 'manager', 'committee']), title: optText(80) });
const staffUpdate = z.object({ role: z.enum(['admin', 'treasurer', 'secretary', 'manager', 'committee']).optional(), status: z.enum(['active', 'disabled']).optional(), title: optText(80) });

// ---------- finance ----------
const chargeUpsert = z.object({ name: text(80, 2), calculation: z.enum(['fixed', 'per_sqft']).default('fixed'), amountPaise: paise, flatCategory: optText(40), active: z.boolean().default(true) });
const invoiceGenerate = z.object({ period, buildingId: objectId.optional(), dueDate: date.optional() });
const invoiceQuery = pageQuery.extend({ period: period.optional(), buildingId: objectId.optional(), flatId: objectId.optional(), overdue: z.enum(['true', 'false']).optional() });
const offlinePayment = z.object({ amountPaise: positivePaise, method: z.enum(['cash', 'bank_transfer', 'cheque', 'upi_direct']), paidOn: date.optional(), referenceNumber: optText(100), note: optText(500), idempotencyKey: z.string().max(80).optional() });
const refundRequest = z.object({ amountPaise: positivePaise.optional(), reason: text(300, 3) });
const expenseCreate = z.object({ category: text(60, 2), vendor: optText(120), description: optText(500), amountPaise: positivePaise, paidOn: date, account: z.enum(['bank', 'cash']).default('bank'), referenceNumber: optText(100), attachments: mediaIds });
const otherIncome = z.object({ category: text(60, 2), description: optText(500), amountPaise: positivePaise, receivedOn: date, account: z.enum(['bank', 'cash']).default('bank') });
const adjustment = z.object({ direction: z.enum(['credit', 'debit']), amountPaise: positivePaise, account: z.enum(['bank', 'cash', 'gateway']), category: text(60, 2), memo: text(500, 5), date: date.optional() });
const reportQuery = z.object({ format: z.enum(['json', 'pdf', 'xlsx']).default('json'), period: period.optional(), year: z.coerce.number().int().optional(), from: date.optional(), to: date.optional(), flatId: objectId.optional() });
const paymentConfirm = z.object({ orderId: z.string().min(5).max(60), paymentId: z.string().min(5).max(60), signature: z.string().min(10).max(200) });

// ---------- platform ----------
/**
 * Keys of the NIVASA service-category icon set. The drawings live in serviceIcons.json (Adda_App, Admin_Panel and
 * SocialPanel keep identical copies; ui-lint checks this list matches them). Admins pick one per service category.
 */
const SERVICE_ICON_KEYS = ["plumbing","electrical","cleaning","ac","appliance","carpentry","painting","pest-control","gardening","salon","laundry","cook","driver","security","movers","cctv","water-purifier","interior","tutor","childcare","eldercare","petcare","car-wash","computer","mobile","masonry","waterproofing","locksmith","solar","inverter","geyser","tv","fitness","events","photography","tailoring","medical","legal","glass","home-repair","others"];
const SERVICE_ICON_SET = new Set(SERVICE_ICON_KEYS);
function assertServiceIcon(kind, icon) {
  if (kind === 'service' && icon && !SERVICE_ICON_SET.has(icon)) throw badRequest('Choose an icon from the NIVASA icon list');
}
/** Best-guess icon for a service category name (used to upgrade categories created before icons were selectable). */
const SERVICE_ICON_GUESS = [
  [/plumb|pipe|tap|drain/i, 'plumbing'], [/electric|wiring/i, 'electrical'], [/clean|housekeep|maid/i, 'cleaning'], [/\bac\b|air ?con/i, 'ac'],
  [/appliance|fridge|washing/i, 'appliance'], [/carpent|wood/i, 'carpentry'], [/paint/i, 'painting'], [/pest|termite/i, 'pest-control'],
  [/garden|plant|lawn/i, 'gardening'], [/salon|beauty|spa|hair/i, 'salon'], [/laundry|iron/i, 'laundry'], [/cook|chef|tiffin/i, 'cook'],
  [/driver/i, 'driver'], [/security|guard/i, 'security'], [/pack|mover|shift/i, 'movers'], [/cctv|camera/i, 'cctv'], [/\bro\b|purifier/i, 'water-purifier'],
  [/interior|decor/i, 'interior'], [/tutor|tuition|teach/i, 'tutor'], [/baby|child|nanny/i, 'childcare'], [/elder|nurs/i, 'eldercare'], [/pet|dog|vet/i, 'petcare'],
  [/car|vehicle/i, 'car-wash'], [/computer|laptop/i, 'computer'], [/mobile|phone/i, 'mobile'], [/mason|civil|tile/i, 'masonry'], [/waterproof|seepage/i, 'waterproofing'],
  [/lock/i, 'locksmith'], [/solar/i, 'solar'], [/inverter|battery/i, 'inverter'], [/geyser|heater/i, 'geyser'], [/\btv\b|television/i, 'tv'], [/fitness|yoga|gym/i, 'fitness'],
  [/event|party|wedding/i, 'events'], [/photo/i, 'photography'], [/tailor|stitch/i, 'tailoring'], [/doctor|medical|health/i, 'medical'], [/legal|lawyer|document/i, 'legal'],
  [/glass|alumin|weld|grill/i, 'glass'], [/handyman|repair/i, 'home-repair'],
];
const guessServiceIcon = (name = '') => SERVICE_ICON_GUESS.find(([rx]) => rx.test(name))?.[1] || 'others';

const categoryUpsert = z.object({ kind: z.enum(['complaint', 'service', 'marketplace', 'product']), name: text(80, 2), icon: optText(60), description: optText(300), active: z.boolean().default(true), sortOrder: z.number().int().min(0).max(1000).default(0) });
const societyPayments = z.object({ onlineEnabled: z.boolean(), settlementMode: z.enum(['none', 'razorpay_route', 'society_merchant', 'cashfree_split', 'platform_collect']), linkedAccountId: z.string().trim().max(60).optional() });
const platformSetting$1 = z.object({ value: z.union([z.boolean(), z.number(), z.string().max(500)]) });
const adminCreate = z.object({ name: text(120, 2), email, phone: phone.optional(), role: z.enum(['admin', 'treasurer', 'secretary', 'manager', 'committee']).default('admin') });

/** Public, authentication, account and cross-role routes. */
const router = Router();

// ---- public ----
router.get('/public/config', config);
router.get('/public/categories', categories);
router.get('/public/societies', validate({ query: societySearch }), searchSocieties);
router.get('/public/societies/:id/buildings', validate({ params: idParam }), societyBuildings);
router.post('/public/society-registrations', publicFormLimiter, validate({ body: registration }), submitRegistration);
router.post('/public/society-registrations/status', publicFormLimiter, validate({ body: registrationStatus }), registrationStatus$1);
router.post('/public/society-registrations/activate', publicFormLimiter, validate({ body: registrationActivate }), activateRegistration);
router.patch('/public/society-registrations', publicFormLimiter, validate({ body: registrationUpdate }), updateRegistration);
router.post('/public/society-registrations/documents', drainUnreadBody, publicFormLimiter, uploadMiddleware, uploadRegistrationDocument);
router.get('/public/geocode', geocodeLimiter, validate({ query: geocodeQuery }), geocodeSearch);
router.get('/public/geocode/reverse', geocodeLimiter, validate({ query: geocodeReverseQuery }), geocodeReverse);

// ---- auth ----
router.get('/auth/otp/status', otpStatus);
router.post('/auth/otp/request', otpLimiter, validate({ body: otpRequest }), requestOtp);
router.post('/auth/otp/verify', otpLimiter, validate({ body: otpVerify }), verifyOtp);
router.post('/auth/refresh', refreshLimiter, validate({ body: refresh }), refresh$1);
router.post('/auth/admin/login', loginLimiter, validate({ body: adminLogin }), adminLogin$1);
router.post('/auth/resident/register', loginLimiter, validate({ body: residentRegisterBody }), residentRegister);
router.post('/auth/resident/login', loginLimiter, validate({ body: residentLoginBody }), residentLogin);
router.post('/auth/gate/login', loginLimiter, validate({ body: gateLoginBody }), gateLogin);
router.post('/auth/partner/login', loginLimiter, validate({ body: gateLoginBody }), partnerLogin);
router.post('/auth/password/setup', loginLimiter, validate({ body: passwordSetup }), completePasswordSetup);
router.post('/auth/password/reset-request', loginLimiter, validate({ body: passwordResetRequest }), requestPasswordReset);
router.post('/auth/logout', authenticateAny, logout);
router.post('/auth/logout-all', authenticateAny, logoutAll);

// ---- account (any signed-in user) ----
router.get('/me', authenticate, me);
router.patch('/me', authenticate, validate({ body: updateMe }), updateMe$1);
router.post('/me/password', authenticateAny, loginLimiter, validate({ body: changePasswordBody }), changeOwnPassword);
router.post('/push-tokens', authenticate, validate({ body: pushToken }), registerPushToken);
router.delete('/push-tokens', authenticate, validate({ body: pushToken }), removePushToken);
router.post('/uploads', drainUnreadBody, authenticate, uploadLimiter, uploadMiddleware, uploadMedia);

router.get('/notifications', authenticate, validate({ query: pageQuery }), listNotifications);
router.post('/notifications/read-all', authenticate, markAllRead);
router.post('/notifications/:id/read', authenticate, validate({ params: idParam }), markNotificationRead);

// ---- memberships (no approved membership needed) ----
router.get('/memberships', authenticate, myMemberships);
router.post('/memberships', authenticate, validate({ body: membershipRequest }), requestMembership);
router.post('/memberships/:id/cancel', authenticate, validate({ params: idParam }), cancelMembership);

async function platformSetting(key, fallback) {
  const s = await PlatformSetting.findOne({ key }).lean();
  return s ? s.value : fallback;
}

/** Listings tied to a society follow that society's rule; independent listings follow the platform rule. */
async function needsApproval(societyId) {
  if (societyId) {
    const s = await Society.findById(societyId).select('settings').lean();
    return s?.settings?.listingsRequireApproval !== false;
  }
  return (await platformSetting('listings.requireApproval', true)) !== false;
}

async function approvedSocietyOf(userId) {
  const m = await SocietyMembership.findOne({ user: userId, status: 'approved' }).select('society').lean();
  return m?.society || null;
}

async function alertModerators(societyId, title) {
  const staff = societyId ? await SocietyStaff.find({ society: societyId, status: 'active', role: { $in: ['admin', 'secretary', 'manager'] } }).select('user').lean() : [];
  if (staff.length) notifyUsers(staff.map((s) => s.user), { society: societyId, type: 'listing', title: 'Listing awaiting review', body: title, route: 'listings' }).catch(() => {});
}

const presentListing = (l, userId) => ({
  ...l,
  photos: presentMedia(l.photos),
  mine: String(l.owner?._id || l.owner || l.seller?._id || l.seller || l.provider?._id || l.provider) === String(userId),
  owner: undefined,
  seller: undefined,
  provider: undefined,
  postedBy: l.owner?.name || l.seller?.name || l.provider?.name || undefined,
  // Listed by a vendor account (only KYC-approved vendors can create property and service listings).
  verifiedVendor: (l.owner || l.provider)?.accountType === 'vendor',
  society: l.society?.name ? { _id: l.society._id, name: l.society.name } : l.society,
  reportCount: undefined,
  // Old service documents may still carry a commission snapshot: never sent (pricing comes from presentOffer).
  commissionBps: undefined,
  // A service's shop location is used for "near me" (members get distanceKm); only the owner gets the point.
  location: String(l.owner?._id || l.owner || l.seller?._id || l.seller || l.provider?._id || l.provider) === String(userId) ? presentLocation(l) : undefined,
  locationLabel: undefined,
});

/**
 * Live member price of a vendor's service. NIVASA's commission is added ON TOP of the vendor's price; the member
 * discount is a share OF that commission. "Price on request" has no commission or discount up front.
 * The one place these numbers are computed (bookings snapshot the result).
 */
function offerPricing(pricePaise, priceType, rates) {
  const commissionBps = rates?.commissionBps || 0;
  const discountBps = rates?.memberDiscountBps || 0;
  if (priceType === 'on_quote' || !(pricePaise > 0)) return { vendorPricePaise: null, commissionBps, commissionPaise: null, memberPricePaise: null, discountBps, discountPaise: 0, vendorEarningsPaise: null };
  // Members see and pay the vendor's price. NIVASA's commission is taken OUT of it (vendor earns price − commission);
  // the optional member discount is a share of that commission, paid by NIVASA (vendor earnings unchanged).
  const commissionPaise = Math.round((pricePaise * commissionBps) / 10_000);
  const discountPaise = Math.round((commissionPaise * discountBps) / 10_000);
  return { vendorPricePaise: pricePaise, commissionBps, commissionPaise, memberPricePaise: pricePaise, discountBps, discountPaise, vendorEarningsPaise: pricePaise - commissionPaise };
}

const presentRates = (p) => ({ commissionPercent: (p?.commissionBps || 0) / 100, memberDiscountPercent: (p?.memberDiscountBps || 0) / 100 });

/**
 * Sub-admin share of one payment (skills/subadmin-earnings): when the vendor was added by a sub-admin and the owner set
 * a share, the sub-admin earns `round(net × share%)` of NIVASA's net (commission − member discount). Returned fields
 * are stored on `payment` with the rest of the settlement; nothing when there is no share or no net.
 */
async function subAdminShareFor(vendorId, netToPlatformPaise) {
  if (!(netToPlatformPaise > 0)) return {};
  const p = await VendorProfile.findOne({ user: vendorId }).select('createdBy subAdminShareBps').lean();
  if (!p?.createdBy || !(p.subAdminShareBps > 0)) return {};
  if (!(await User.exists({ _id: p.createdBy, platformRole: 'sub_admin' }))) return {};
  return { subAdmin: p.createdBy, subAdminShareBps: p.subAdminShareBps, subAdminSharePaise: Math.round((netToPlatformPaise * p.subAdminShareBps) / 10_000) };
}
const withSubAdminShare = async (vendorId, payment) => ({ ...payment, ...(await subAdminShareFor(vendorId, payment.netToPlatformPaise)) });
const logoOut = (m) => (m?._id && m.mimeType ? { _id: m._id, url: mediaUrl(m) } : null);

/** Vendor profiles (shop + rates) for a page of services, in one query. */
async function offerProfiles(items) {
  const ids = [...new Set(items.map((l) => String(l.provider?._id || l.provider)))];
  if (!ids.length) return new Map();
  const rows = await VendorProfile.find({ user: { $in: ids } }).select('user shopName businessName logo commissionBps memberDiscountBps').populate('logo').lean();
  return new Map(rows.map((p) => [String(p.user), p]));
}

/** A service for one viewer: members get the member price and the discount offer only; the owner also gets the rates. */
function presentOffer(l, viewerId, profile) {
  const base = presentListing(l, viewerId);
  const p = offerPricing(l.pricePaise, l.priceType, profile);
  const shop = { name: profile?.shopName || profile?.businessName || l.provider?.name || null, logoUrl: mediaUrl(profile?.logo?.mimeType ? profile.logo : null) };
  const payableWithDiscountPaise = p.memberPricePaise != null ? p.memberPricePaise - p.discountPaise : null;
  if (base.mine) {
    return {
      ...base,
      shop,
      pricing: { vendorPricePaise: p.vendorPricePaise, vendorEarningsPaise: p.vendorEarningsPaise, commissionPercent: p.commissionBps / 100, commissionPaise: p.commissionPaise, memberPricePaise: p.memberPricePaise, memberDiscountPercent: p.discountBps / 100, discountPaise: p.discountPaise, payableWithDiscountPaise },
    };
  }
  return {
    ...base,
    pricePaise: p.memberPricePaise ?? undefined,
    shop,
    pricing: { memberPricePaise: p.memberPricePaise, discountAvailable: p.discountPaise > 0, discountPaise: p.discountPaise, payableWithDiscountPaise },
  };
}

async function presentOffers(items, viewerId) {
  const profiles = await offerProfiles(items);
  return items.map((l) => presentOffer(l, viewerId, profiles.get(String(l.provider?._id || l.provider))));
}

// ======================= Property =======================
async function browseProperties(req, res) {
  const q = req.valid.query;
  const filter = { moderationStatus: 'approved', availability: 'available' };
  if (q.listingType) filter.listingType = q.listingType;
  if (q.propertyType) filter.propertyType = q.propertyType;
  if (q.city) filter.city = new RegExp(`^${escapeRegex(q.city)}`, 'i');
  if (q.locality) filter.locality = new RegExp(escapeRegex(q.locality), 'i');
  if (q.bedrooms !== undefined) filter.bedrooms = { $gte: q.bedrooms };
  if (q.minPrice !== undefined || q.maxPrice !== undefined) filter.pricePaise = { ...(q.minPrice !== undefined && { $gte: q.minPrice }), ...(q.maxPrice !== undefined && { $lte: q.maxPrice }) };
  if (q.q) filter.$or = [{ title: new RegExp(escapeRegex(q.q), 'i') }, { locality: new RegExp(escapeRegex(q.q), 'i') }, { city: new RegExp(escapeRegex(q.q), 'i') }];
  const populate = [{ path: 'photos' }, { path: 'society', select: 'name' }, { path: 'owner', select: 'name accountType' }];
  // Boosted listings for this location come first on page 1 (marked sponsored) and are not repeated below.
  const sponsored = await sponsoredMatches(PropertyListing, 'property', filter, q.city || req.user.city, populate);
  if (sponsored.length) filter._id = { $nin: sponsored.map((l) => l._id) };
  const page = await pagedFind(PropertyListing, filter, q, { sortable: ['createdAt', 'pricePaise'], populate });
  const top = (q.page || 1) === 1 ? sponsored.map((l) => ({ ...presentListing(l, req.user._id), sponsored: true })) : [];
  res.json({ ...page, sponsoredCount: top.length, items: [...top, ...page.items.map((l) => presentListing(l, req.user._id))] });
}

async function myProperties(req, res) {
  const page = await pagedFind(PropertyListing, { owner: req.user._id, moderationStatus: { $ne: 'removed' } }, req.valid.query, { populate: [{ path: 'photos' }, { path: 'society', select: 'name' }] });
  res.json({ ...page, items: page.items.map((l) => ({ ...presentListing(l, req.user._id), mine: true })) });
}

async function getProperty(req, res) {
  const l = await PropertyListing.findById(req.valid.params.id).populate('photos').populate('society', 'name city').populate('owner', 'name accountType').lean();
  const mine = l && String(l.owner?._id) === String(req.user._id);
  if (!l || (!mine && (l.moderationStatus !== 'approved' || l.availability === 'inactive'))) throw notFound('Listing');
  res.json(presentListing(l, req.user._id));
}

/** New property and service listings come only from vendors whose KYC the platform has approved. */
async function assertListingVendor(user) {
  if (user.accountType !== 'vendor') throw new AppError(403, 'VENDOR_ONLY', 'Only vendor accounts can list properties and services. Members can browse and book them.');
  const p = await VendorProfile.findOne({ user: user._id }).select('kycStatus').lean();
  if (p?.kycStatus !== 'approved') {
    throw new AppError(403, 'KYC_REQUIRED', p?.kycStatus === 'pending' ? 'Your KYC is under review. You can start listing once it is approved.' : 'Complete your KYC (PAN, Aadhaar and bank details) to start listing.');
  }
}

async function createProperty(req, res) {
  await assertListingVendor(req.user);
  const { photos, ...data } = req.valid.body;
  const photoIds = await claimMedia(photos, { owner: req.user._id, purpose: 'property', max: 10 });
  // Vendors are outside every society, so their listings follow the platform's moderation rule.
  const approval = await needsApproval(null);
  const listing = await PropertyListing.create({ ...data, photos: photoIds, owner: req.user._id, contactName: data.contactName || req.user.name, moderationStatus: approval ? 'pending' : 'approved' });
  res.status(201).json(listing);
}

async function updateProperty(req, res) {
  const listing = await PropertyListing.findOne({ _id: req.valid.params.id, owner: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (!listing) throw notFound('Listing');
  const { photos, linkToMySociety, ...data } = req.valid.body;
  const contentChanged = Object.keys(data).some((k) => !['availability'].includes(k)) || photos;
  Object.assign(listing, data);
  if (photos) listing.photos = await claimMedia(photos, { owner: req.user._id, purpose: 'property', max: 10 });
  // Edited content goes back to review when moderation applies.
  if (contentChanged && (await needsApproval(listing.society))) listing.moderationStatus = 'pending';
  await listing.save();
  res.json(listing);
}

async function deleteProperty(req, res) {
  const r = await PropertyListing.updateOne({ _id: req.valid.params.id, owner: req.user._id }, { moderationStatus: 'removed', availability: 'inactive', moderationNote: 'Deleted by owner' });
  if (!r.matchedCount) throw notFound('Listing');
  res.json({ ok: true });
}

// ======================= Marketplace =======================
async function marketplaceCategories(_req, res) {
  res.json({ items: await ServiceCategory.find({ kind: 'marketplace', society: null, active: true }).sort({ sortOrder: 1, name: 1 }).select('name icon').lean() });
}

async function browseMarketplace(req, res) {
  const q = req.valid.query;
  const mySociety = await approvedSocietyOf(req.user._id);
  const filter = { moderationStatus: 'approved', status: 'active', $or: [{ visibility: 'public' }, ...(mySociety ? [{ visibility: 'society', society: mySociety }] : [])] };
  if (q.categoryId) filter.category = q.categoryId;
  if (q.city) filter.city = new RegExp(`^${escapeRegex(q.city)}`, 'i');
  if (q.minPrice !== undefined || q.maxPrice !== undefined) filter.pricePaise = { ...(q.minPrice !== undefined && { $gte: q.minPrice }), ...(q.maxPrice !== undefined && { $lte: q.maxPrice }) };
  if (q.q) filter.title = new RegExp(escapeRegex(q.q), 'i');
  const page = await pagedFind(MarketplaceListing, filter, q, { sortable: ['createdAt', 'pricePaise'], populate: [{ path: 'photos' }, { path: 'category', select: 'name icon' }, { path: 'seller', select: 'name' }, { path: 'society', select: 'name' }] });
  res.json({ ...page, items: page.items.map((l) => presentListing(l, req.user._id)) });
}

async function myMarketplace(req, res) {
  const page = await pagedFind(MarketplaceListing, { seller: req.user._id, moderationStatus: { $ne: 'removed' } }, req.valid.query, { populate: [{ path: 'photos' }, { path: 'category', select: 'name icon' }] });
  res.json({ ...page, items: page.items.map((l) => ({ ...presentListing(l, req.user._id), mine: true })) });
}

async function getMarketplaceItem(req, res) {
  const l = await MarketplaceListing.findById(req.valid.params.id).populate('photos').populate('category', 'name icon').populate('seller', 'name').populate('society', 'name').lean();
  const mine = l && String(l.seller?._id) === String(req.user._id);
  if (!l) throw notFound('Listing');
  if (!mine) {
    if (l.moderationStatus !== 'approved' || l.status === 'inactive') throw notFound('Listing');
    if (l.visibility === 'society' && String(await approvedSocietyOf(req.user._id)) !== String(l.society?._id)) throw notFound('Listing');
  }
  res.json(presentListing(l, req.user._id));
}

async function createMarketplaceItem(req, res) {
  const { categoryId, photos, visibility, ...data } = req.valid.body;
  const category = await ServiceCategory.findOne({ _id: categoryId, kind: 'marketplace', active: true }).lean();
  if (!category) throw badRequest('Choose a valid category');
  const society = await approvedSocietyOf(req.user._id);
  if (visibility === 'society' && !society) throw badRequest('Society-only listings need an approved membership');
  const photoIds = await claimMedia(photos, { owner: req.user._id, purpose: 'marketplace', max: 6 });
  const approval = await needsApproval(society);
  const listing = await MarketplaceListing.create({ ...data, category: category._id, visibility, photos: photoIds, seller: req.user._id, society, contactName: data.contactName || req.user.name, moderationStatus: approval ? 'pending' : 'approved' });
  if (approval) alertModerators(society, data.title);
  res.status(201).json(listing);
}

async function updateMarketplaceItem(req, res) {
  const listing = await MarketplaceListing.findOne({ _id: req.valid.params.id, seller: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (!listing) throw notFound('Listing');
  const { categoryId, photos, ...data } = req.valid.body;
  if (categoryId) {
    const category = await ServiceCategory.findOne({ _id: categoryId, kind: 'marketplace', active: true }).lean();
    if (!category) throw badRequest('Choose a valid category');
    listing.category = category._id;
  }
  const contentChanged = Object.keys(data).some((k) => k !== 'status') || photos || categoryId;
  Object.assign(listing, data);
  if (photos) listing.photos = await claimMedia(photos, { owner: req.user._id, purpose: 'marketplace', max: 6 });
  if (contentChanged && (await needsApproval(listing.society))) listing.moderationStatus = 'pending';
  await listing.save();
  res.json(listing);
}

async function deleteMarketplaceItem(req, res) {
  const r = await MarketplaceListing.updateOne({ _id: req.valid.params.id, seller: req.user._id }, { moderationStatus: 'removed', status: 'inactive', moderationNote: 'Deleted by seller' });
  if (!r.matchedCount) throw notFound('Listing');
  res.json({ ok: true });
}

// ======================= Service offers =======================
/** Max live (not removed) offers per person — keeps the directory useful and limits spam. */
const OFFER_LIMIT = 10;
const offerPopulate = [{ path: 'photos' }, { path: 'category', select: 'name icon' }, { path: 'provider', select: 'name accountType' }, { path: 'society', select: 'name' }];

/** Platform service categories, plus the provider's own society categories when they are an approved member. */
async function offerCategory(categoryId, society) {
  const c = await ServiceCategory.findOne({ _id: categoryId, kind: 'service', active: true, $or: [{ society: null }, ...(society ? [{ society }] : [])] }).lean();
  if (!c) throw badRequest('Choose a valid service category');
  return c;
}

async function offerCategories(req, res) {
  res.json({ items: await categoriesFor('service', await approvedSocietyOf(req.user._id)) });
}

/** Max services considered for one "near me" search (sorted by distance in memory, then paged). */
const NEAR_ME_SCAN = 1000;

async function browseOffers(req, res) {
  const q = req.valid.query;
  const near = q.lat !== undefined;
  const mySociety = await approvedSocietyOf(req.user._id);
  if (q.mySociety === 'true' && !mySociety) return res.json({ items: [], page: 1, limit: q.limit || 20, total: 0, pages: 0 });
  const and = [{ $or: [{ visibility: 'public' }, ...(mySociety ? [{ visibility: 'society', society: mySociety }] : [])] }];
  const filter = { moderationStatus: 'approved', status: 'active', $and: and };
  if (q.mySociety === 'true') filter.society = mySociety;
  if (q.categoryId) filter.category = q.categoryId;
  if (q.city) filter.city = new RegExp(`^${escapeRegex(q.city)}`, 'i');
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    and.push({ $or: [{ title: rx }, { serviceArea: rx }, { description: rx }] });
  }
  if (near) {
    // Near me: same visibility/moderation filter, plus the shop within the radius (services without a location are left out).
    // $centerSphere (Earth radius 6371 km) preselects; the haversine distance decides and orders.
    const radiusKm = q.radiusKm ?? 10;
    filter.location = { $geoWithin: { $centerSphere: [[q.lng, q.lat], radiusKm / 6371] } };
    const rows = await ServiceOffer.find(filter).populate(offerPopulate).limit(NEAR_ME_SCAN).lean();
    const ranked = rows
      .map((l) => ({ l, d: haversineKm(q.lat, q.lng, l.location.coordinates[1], l.location.coordinates[0]) }))
      .filter((x) => x.d <= radiusKm)
      .sort((a, b) => a.d - b.d || String(b.l._id).localeCompare(String(a.l._id)));
    const pageNo = q.page || 1;
    const limit = q.limit || 20;
    const slice = ranked.slice((pageNo - 1) * limit, pageNo * limit);
    const items = await presentOffers(slice.map((x) => x.l), req.user._id);
    return res.json({
      items: items.map((it, i) => ({ ...it, distanceKm: Math.round(slice[i].d * 10) / 10 })),
      page: pageNo,
      limit,
      total: ranked.length,
      pages: Math.ceil(ranked.length / limit),
      sponsoredCount: 0,
      near: { lat: q.lat, lng: q.lng, radiusKm },
    });
  }
  const sponsored = q.mySociety === 'true' ? [] : await sponsoredMatches(ServiceOffer, 'service', filter, q.city || req.user.city, offerPopulate);
  if (sponsored.length) filter._id = { $nin: sponsored.map((l) => l._id) };
  const page = await pagedFind(ServiceOffer, filter, q, { sortable: ['createdAt', 'pricePaise'], populate: offerPopulate });
  const top = (q.page || 1) === 1 ? sponsored : [];
  const items = await presentOffers([...top, ...page.items], req.user._id);
  res.json({ ...page, sponsoredCount: top.length, items: items.map((it, i) => (i < top.length ? { ...it, sponsored: true } : it)) });
}

async function myOffers(req, res) {
  const page = await pagedFind(ServiceOffer, { provider: req.user._id, moderationStatus: { $ne: 'removed' } }, req.valid.query, { populate: offerPopulate });
  res.json({ ...page, items: (await presentOffers(page.items, req.user._id)).map((l) => ({ ...l, mine: true })) });
}

async function getOffer(req, res) {
  const l = await ServiceOffer.findById(req.valid.params.id).populate(offerPopulate).lean();
  if (!l) throw notFound('Service');
  const mine = String(l.provider?._id) === String(req.user._id);
  if (!mine) {
    if (l.moderationStatus !== 'approved' || l.status !== 'active') throw notFound('Service');
    if (l.visibility === 'society' && String(await approvedSocietyOf(req.user._id)) !== String(l.society?._id)) throw notFound('Service');
  }
  if (mine && l.moderationStatus === 'removed') throw notFound('Service');
  res.json((await presentOffers([l], req.user._id))[0]);
}

async function createOffer(req, res) {
  await assertListingVendor(req.user);
  const { categoryId, photos, ...data } = req.valid.body;
  const live = await ServiceOffer.countDocuments({ provider: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (live >= OFFER_LIMIT) throw new AppError(409, 'OFFER_LIMIT', `You can have up to ${OFFER_LIMIT} services listed. Delete one you no longer offer first.`);
  const category = await offerCategory(categoryId, null);
  const photoIds = await claimMedia(photos, { owner: req.user._id, purpose: 'service', max: 6 });
  const approval = await needsApproval(null);
  // The service inherits the shop location (for "near me"); moving the shop later updates every service.
  const shop = await VendorProfile.findOne({ user: req.user._id }).select('location locationLabel').lean();
  const offer = await ServiceOffer.create({
    ...data,
    pricePaise: data.priceType === 'on_quote' ? undefined : data.pricePaise,
    category: category._id,
    visibility: 'public',
    photos: photoIds,
    provider: req.user._id,
    contactName: data.contactName || req.user.name,
    ...locationFields(presentLocation(shop)),
    moderationStatus: approval ? 'pending' : 'approved',
  });
  res.status(201).json(offer);
}

async function updateOffer(req, res) {
  const offer = await ServiceOffer.findOne({ _id: req.valid.params.id, provider: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (!offer) throw notFound('Service');
  const { categoryId, photos, ...data } = req.valid.body;
  if (categoryId) offer.category = (await offerCategory(categoryId, offer.society))._id;
  if (data.visibility === 'society' && !offer.society) throw badRequest('Society-only services need an approved society membership');
  // Validate the price against the resulting document, not just the patch.
  const priceType = data.priceType ?? offer.priceType;
  const pricePaise = data.pricePaise !== undefined ? data.pricePaise : offer.pricePaise;
  if (priceType !== 'on_quote' && !(pricePaise > 0)) throw badRequest('Enter a price, or choose "Price on request"');
  const contentChanged = Object.keys(data).some((k) => k !== 'status') || photos || categoryId;
  Object.assign(offer, data);
  if (priceType === 'on_quote') offer.pricePaise = undefined;
  if (photos) offer.photos = await claimMedia(photos, { owner: req.user._id, purpose: 'service', max: 6 });
  if (contentChanged && (await needsApproval(offer.society))) offer.moderationStatus = 'pending';
  await offer.save();
  res.json(offer);
}

async function deleteOffer(req, res) {
  const r = await ServiceOffer.updateOne({ _id: req.valid.params.id, provider: req.user._id, moderationStatus: { $ne: 'removed' } }, { moderationStatus: 'removed', status: 'paused', moderationNote: 'Deleted by provider' });
  if (!r.matchedCount) throw notFound('Service');
  res.json({ ok: true });
}

/** kind → model / owner field, shared by reporting and moderation. */
const LISTING_MODELS = { property: PropertyListing, marketplace: MarketplaceListing, service: ServiceOffer, product: Product };
const LISTING_OWNER = { property: 'owner', marketplace: 'seller', service: 'provider', product: 'vendor' };
const LISTING_ROUTE = { property: 'MyProperties', marketplace: 'MyMarketplace', service: 'MyServices', product: 'MyProducts' };
const listingKind = (k) => (LISTING_MODELS[k] ? k : 'property');
// Society-scoped counts skip models without a society (vendor products are moderated by the platform only).
const pendingListingCount = (filter) => Promise.all(Object.values(LISTING_MODELS).filter((M) => !('society' in filter) || M.schema.path('society')).map((M) => M.countDocuments({ ...filter, moderationStatus: 'pending' }))).then((n) => n.reduce((a, b) => a + b, 0));

const reportListing = (kind) => async (req, res) => {
  const Model = LISTING_MODELS[kind];
  const l = await Model.findOne({ _id: req.valid.params.id, moderationStatus: 'approved' }).lean();
  if (!l) throw notFound('Listing');
  try {
    await ContentReport.create({ society: l.society, targetType: kind, targetId: l._id, reporter: req.user._id, reason: req.valid.body.reason });
  } catch (err) {
    if (err.code === 11000) throw conflict('You have already reported this listing');
    throw err;
  }
  await Model.updateOne({ _id: l._id }, { $inc: { reportCount: 1 } });
  res.status(201).json({ ok: true, message: 'Thanks — moderators will review this listing.' });
};

// ======================= Vendors: KYC, bookings, ads =======================
/** AES-256-GCM with KYC_ENCRYPTION_KEY. Format: v1.<iv>.<tag>.<ciphertext> (base64url). */
function encryptKyc(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', env.kycKey, iv);
  const ct = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

function decryptKyc(blob) {
  if (!blob) return null;
  const [v, iv, tag, ct] = String(blob).split('.');
  if (v !== 'v1' || !env.kycKey) throw unavailable('KYC details cannot be decrypted on this server.', 'KYC_UNAVAILABLE');
  const decipher = crypto.createDecipheriv('aes-256-gcm', env.kycKey, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

// Verhoeff checksum: every genuine Aadhaar number passes it, so typos are caught before review.
const VERHOEFF_D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const VERHOEFF_P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];
const verhoeffValid = (num) => num.split('').reverse().reduce((c, d, i) => VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(d)]], 0) === 0;

const PAN_RX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const digitsOnly = (v) => String(v ?? '').replace(/[\s-]/g, '');
const kycSubmit = z
  .object({
    businessName: text(120, 2),
    businessType: z.enum(['individual', 'business']).default('individual'),
    lineOfBusiness: z.enum(CF_LINES_OF_BUSINESS, { error: 'Choose the line of business from the list' }).optional(),
    gstin: z.string().trim().toUpperCase().regex(GSTIN_RX, 'Enter a valid 15-character GSTIN, e.g. 27ABCDE1234F1Z5').optional(),
    city: text(80, 2),
    address: optText(300),
    pan: z.string().trim().toUpperCase().regex(PAN_RX, 'Enter a valid PAN, e.g. ABCDE1234F'),
    aadhaar: z.string().transform(digitsOnly).refine((v) => /^[2-9]\d{11}$/.test(v) && verhoeffValid(v), 'Enter a valid 12-digit Aadhaar number'),
    bankAccountHolder: text(120, 2),
    bankAccountNumber: z.string().transform(digitsOnly).refine((v) => /^\d{9,18}$/.test(v), 'Enter a valid bank account number (9 to 18 digits)'),
    bankIfsc: z.string().trim().toUpperCase().regex(IFSC_RX, 'Enter a valid IFSC, e.g. SBIN0001234'),
    bankName: optText(120),
    panPhoto: objectId,
    aadhaarFront: objectId,
    aadhaarBack: objectId,
    consent: z.boolean().refine((v) => v === true, 'Please confirm that you agree to KYC verification'),
  })
  .strict();
const kycDecision = z.object({ decision: z.enum(['approved', 'rejected']), note: optText(500) }).refine((v) => v.decision !== 'rejected' || !!v.note, { message: 'Tell the vendor why the KYC was rejected', path: ['note'] });
const BOOKING_MAX_DAYS_AHEAD = 90;
const serviceBookingCreate = z.object({ preferredDate: date, preferredTime: hhmm.optional(), address: text(300, 5), note: optText(500), applyDiscount: z.boolean().optional(), useWallet: z.boolean().optional() }).strict();
const bookingNote = z.object({ note: optText(300) });
const bookingMarkPaid = z.object({ amountPaise: paise.refine((v) => v <= OFFER_MAX_PAISE, 'Amount is too high'), note: optText(300) }).strict();
const adCreate = z.object({ kind: z.enum(AD_KINDS), listingId: objectId, city: text(80, 2), area: optText(120), days: z.number().int().min(1).max(30) }).strict();
const adDecision = z.object({ decision: z.enum(['approved', 'rejected']), note: optText(500) }).refine((v) => v.decision !== 'rejected' || !!v.note, { message: 'Tell the vendor why the ad was rejected', path: ['note'] });
const AD_FILTERS = ['pending', 'active', 'expired', 'rejected', 'cancelled', 'all'];

/** Vendor accounts in the app (any client except gate, which authenticate already refuses). */
function requireVendor(req, _res, next) {
  if (req.user.accountType !== 'vendor' || req.client === 'gate') throw new AppError(403, 'VENDOR_ONLY', 'This is available to vendor accounts only.');
  next();
}

const shopUpdate = z
  .object({ shopName: text(80, 2).optional(), logoId: objectId.nullable().optional(), location: geoInput.nullable().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Send shopName, logoId or location');
const percent2 = z
  .number({ error: 'Enter a percentage' })
  .min(0, 'Use 0 to 100 percent')
  .max(100, 'Use 0 to 100 percent')
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'Use at most 2 decimals');
const vendorPricingBody = z
  .object({ commissionPercent: percent2.optional(), memberDiscountPercent: percent2.optional() })
  .strict()
  .refine((v) => v.commissionPercent !== undefined || v.memberDiscountPercent !== undefined, 'Send commissionPercent and/or memberDiscountPercent');

const KYC_DOCS = ['panPhoto', 'aadhaarFront', 'aadhaarBack'];
/** A GSTIN carries the holder's PAN in characters 3–12. */
function assertGstinMatchesPan(gstin, pan) {
  if (gstin && pan && gstin.slice(2, 12) !== pan) throw new AppError(400, 'VALIDATION_ERROR', 'The GSTIN does not match the PAN', [{ path: 'gstin', message: 'This GSTIN belongs to a different PAN — characters 3 to 12 of a GSTIN are the PAN' }]);
}
const maskTail = (last4, total) => (last4 ? `${'•'.repeat(Math.max(0, total - last4.length))}${last4}` : null);
const docOut = (m, ttl) => (m?._id ? { _id: m._id, url: mediaUrl(m, ttl), mimeType: m.mimeType } : null);

/** Masked KYC view. Document links are short-lived signed URLs (private media). */
function presentVendorProfile(p, docTtl = 600) {
  if (!p) return null;
  return {
    businessName: p.businessName || null,
    businessType: p.businessType,
    lineOfBusiness: p.lineOfBusiness || null,
    gstin: p.gstin || null,
    city: p.city || null,
    address: p.address || null,
    kycStatus: p.kycStatus,
    kycNote: p.kycNote || null,
    submittedAt: p.submittedAt || null,
    reviewedAt: p.reviewedAt || null,
    consentAt: p.consentAt || null,
    pan: maskTail(p.panLast4, 10),
    aadhaar: p.aadhaarLast4 ? `XXXX XXXX ${p.aadhaarLast4}` : null,
    bankAccountHolder: p.bankAccountHolder || null,
    bankAccount: maskTail(p.bankAccountLast4, 10),
    bankIfsc: p.bankIfsc || null,
    bankName: p.bankName || null,
    documents: Object.fromEntries(KYC_DOCS.map((k) => [k, docOut(p[k], docTtl)])),
    shop: { name: p.shopName || null, logo: logoOut(p.logo), location: presentLocation(p) },
    pricing: presentRates(p),
  };
}

async function loadVendorProfile(userId) {
  return VendorProfile.findOneAndUpdate({ user: userId }, { $setOnInsert: { user: userId } }, { upsert: true, returnDocument: 'after' }).populate([...KYC_DOCS, 'logo']).lean();
}

/** Shop settings: name, logo (null removes) and location (null clears). A new location is copied to all the vendor's services. */
async function updateShop(req, res) {
  const { shopName, logoId, location } = req.valid.body;
  const $set = {};
  const $unset = {};
  if (shopName !== undefined) $set.shopName = shopName;
  if (logoId === null) $unset.logo = 1;
  else if (logoId) [$set.logo] = await claimMedia([logoId], { owner: req.user._id, purpose: 'vendor_logo', max: 1 });
  if (location !== undefined) {
    const ops = locationOps(location);
    Object.assign($set, ops.$set || {});
    Object.assign($unset, ops.$unset || {});
  }
  await VendorProfile.updateOne({ user: req.user._id }, { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) }, { upsert: true });
  if (location !== undefined) {
    await ServiceOffer.updateMany({ provider: req.user._id }, locationOps(location));
    await Product.updateMany({ vendor: req.user._id }, locationOps(location));
  }
  if ($set.logo) await UploadedMedia.updateOne({ _id: $set.logo }, { attachedTo: `VendorProfile:${req.user._id}` });
  await audit(req, { action: 'vendor.shop_updated', targetType: 'User', targetId: req.user._id, changes: { shopName, logo: logoId === undefined ? undefined : logoId ? 'set' : 'removed', location: location === undefined ? undefined : location ? 'set' : 'cleared' } });
  res.json({ ...presentVendorProfile(await loadVendorProfile(req.user._id)), kycAvailable: !!env.kycKey });
}

async function getVendorProfile(req, res) {
  const profile = await loadVendorProfile(req.user._id);
  res.json({ ...presentVendorProfile(profile), kycAvailable: !!env.kycKey, payout: presentPayout(profile) });
}

async function submitKyc(req, res) {
  if (!env.kycKey) throw unavailable('Vendor verification is not set up on this server yet. Please try again later.', 'KYC_UNAVAILABLE');
  const b = req.valid.body;
  const p = (await VendorProfile.findOne({ user: req.user._id })) || new VendorProfile({ user: req.user._id });
  if (p.kycStatus === 'approved') throw conflict('Your KYC is already approved. Contact support to change verified details.', 'KYC_APPROVED');
  assertGstinMatchesPan(b.gstin, b.pan);
  const docs = KYC_DOCS.map((k) => b[k]);
  if (new Set(docs.map(String)).size !== docs.length) throw badRequest('Upload a separate photo for PAN, Aadhaar front and Aadhaar back');
  await claimMedia(docs, { owner: req.user._id, purpose: 'kyc', max: 3 });
  Object.assign(p, {
    businessName: b.businessName,
    businessType: b.businessType,
    lineOfBusiness: b.lineOfBusiness ?? p.lineOfBusiness,
    gstin: b.gstin,
    city: b.city,
    address: b.address,
    panEnc: encryptKyc(b.pan),
    panLast4: b.pan.slice(-4),
    aadhaarEnc: encryptKyc(b.aadhaar),
    aadhaarLast4: b.aadhaar.slice(-4),
    bankAccountHolder: b.bankAccountHolder,
    bankAccountEnc: encryptKyc(b.bankAccountNumber),
    bankAccountLast4: b.bankAccountNumber.slice(-4),
    bankIfsc: b.bankIfsc,
    bankName: b.bankName,
    panPhoto: b.panPhoto,
    aadhaarFront: b.aadhaarFront,
    aadhaarBack: b.aadhaarBack,
    consentAt: new Date(),
    kycStatus: 'pending',
    kycNote: undefined,
    submittedAt: new Date(),
    reviewedBy: undefined,
    reviewedAt: undefined,
  });
  await p.save();
  await UploadedMedia.updateMany({ _id: { $in: docs } }, { attachedTo: `VendorProfile:${p._id}` });
  await audit(req, { action: 'vendor.kyc_submitted', targetType: 'VendorProfile', targetId: p._id, summary: b.businessName });
  res.json({ ...presentVendorProfile(await loadVendorProfile(req.user._id)), kycAvailable: true });
}

const countBy = (rows) => Object.fromEntries(rows.map((r) => [r._id, r.n]));
const adPhase = (a, now = new Date()) => (a.status !== 'approved' ? a.status : a.endsAt && a.endsAt <= now ? 'expired' : 'active');

async function vendorDashboard(req, res) {
  const v = req.user._id;
  const now = new Date();
  const [props, offers, bookings, ads, profile, cash] = await Promise.all([
    PropertyListing.aggregate([{ $match: { owner: v, moderationStatus: { $ne: 'removed' } } }, { $group: { _id: '$moderationStatus', n: { $sum: 1 } } }]),
    ServiceOffer.aggregate([{ $match: { provider: v, moderationStatus: { $ne: 'removed' } } }, { $group: { _id: '$moderationStatus', n: { $sum: 1 } } }]),
    ServiceBooking.aggregate([{ $match: { vendor: v } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    AdCampaign.find({ vendor: v, status: { $in: ['pending', 'approved'] } }).select('status startsAt endsAt').lean(),
    VendorProfile.findOne({ user: v }).select('businessName shopName kycStatus kycNote commissionBps memberDiscountBps').lean(),
    ServiceBooking.aggregate([{ $match: { vendor: v, 'payment.status': 'paid' } }, { $group: SETTLEMENT_GROUP }]),
  ]);
  res.json({
    businessName: profile?.businessName || req.user.name,
    kycStatus: profile?.kycStatus || 'not_submitted',
    kycNote: profile?.kycNote || null,
    properties: countBy(props),
    services: countBy(offers),
    bookings: countBy(bookings),
    ads: { pending: ads.filter((a) => a.status === 'pending').length, active: ads.filter((a) => adPhase(a, now) === 'active').length },
    cashCollectedPaise: cash[0]?.cash || 0,
    paidBookings: cash[0]?.n || 0,
    settlement: presentSettlement(cash[0]),
    shopName: profile?.shopName || null,
    // This vendor's own rates, set by NIVASA: commission added on top of their prices, member discount = share of it.
    pricing: presentRates(profile),
  });
}

// ---------- service bookings ----------
const bookingPopulate = [{ path: 'offer', select: 'title city category photos contactName contactPhone whatsappAvailable', populate: [{ path: 'photos' }, { path: 'category', select: 'name icon' }] }];

/** Settlement numbers of a recorded payment (old bookings: vendor earnings = cash − net). */
const settlementOf = (pay) => {
  const cash = pay?.amountPaise ?? 0;
  const net = pay?.netToPlatformPaise ?? 0;
  return { cashPaise: cash, grossPaise: pay?.grossPaise ?? cash, commissionPaise: pay?.commissionPaise ?? 0, discountPaise: pay?.discountPaise ?? 0, walletPaise: pay?.walletPaise ?? 0, netToPlatformPaise: net, vendorEarningsPaise: pay?.vendorEarningsPaise ?? cash - net, platformOwesVendorPaise: pay?.platformOwesVendorPaise ?? 0 };
};
/** One settlement formula for every payment: NIVASA pays the discount and the member's wallet out of its commission. */
function settle({ amountPaise, commissionPaise = 0, discountPaise = 0, walletPaise = 0, commissionBps = 0 }) {
  const netToPlatformPaise = commissionPaise - discountPaise - walletPaise;
  return { amountPaise, grossPaise: amountPaise + discountPaise + walletPaise, discountPaise, walletPaise, commissionBps, commissionPaise, netToPlatformPaise, vendorEarningsPaise: amountPaise - netToPlatformPaise, platformOwesVendorPaise: Math.max(0, -netToPlatformPaise) };
}

function presentBooking(b, viewerId) {
  const asVendor = String(b.vendor?._id || b.vendor) === String(viewerId);
  const o = b.offer && typeof b.offer === 'object' && b.offer._id ? b.offer : null;
  const paid = b.payment?.status === 'paid';
  const v2 = b.pricingVersion === 2;
  const memberPrice = v2 ? (b.memberPricePaise ?? null) : (b.pricePaise ?? null);
  const discount = b.discountPaise || 0;
  const wallet = b.walletPaise || 0;
  return {
    _id: b._id,
    status: b.status,
    offerTitle: b.offerTitle,
    priceType: b.priceType,
    pricePaise: b.pricePaise ?? null,
    preferredDate: b.preferredDate,
    preferredTime: b.preferredTime || null,
    address: b.address,
    note: b.note || null,
    // What the member pays: member price − discount (null for "price on request"). The vendor also sees their own
    // price and the rates; members never do.
    pricing: {
      memberPricePaise: memberPrice,
      listPricePaise: memberPrice,
      discountApplied: discount > 0,
      discountPaise: discount,
      walletPaise: wallet,
      payablePaise: memberPrice != null ? Math.max(0, memberPrice - discount - wallet) : null,
      ...(asVendor && {
        vendorPricePaise: v2 ? (b.vendorPricePaise ?? null) : (b.pricePaise ?? null),
        commissionPercent: (b.commissionBps || 0) / 100,
        commissionPaise: v2 ? (b.commissionPaise ?? null) : null,
        memberDiscountPercent: (b.discountBps || 0) / 100,
        // What the vendor earns: member price − commission (NIVASA pays the discount and the member's wallet).
        vendorEarningsPaise: memberPrice != null && v2 ? memberPrice - (b.commissionPaise || 0) : null,
      }),
    },
    payment: {
      status: b.payment?.status || 'unpaid',
      method: b.payment?.method || null,
      amountPaise: b.payment?.amountPaise ?? null,
      paidAt: b.payment?.paidAt || null,
      note: b.payment?.note || null,
      // The settlement with NIVASA is the vendor's business, not the member's.
      ...(asVendor && paid && settlementOf(b.payment)),
    },
    timeline: (b.timeline || []).map((t) => ({ status: t.status, note: t.note || null, at: t.at })),
    offer: o ? { _id: o._id, title: o.title, city: o.city, category: o.category, photo: presentMedia(o.photos)[0] || null } : { _id: b.offer },
    // The vendor needs the customer's contact to do the job; the customer sees the vendor's public contact.
    customer: asVendor ? { name: b.customerName || null, phone: b.customerPhone || null } : undefined,
    vendor: !asVendor && o ? { name: o.contactName || null, phone: o.contactPhone || null, whatsappAvailable: o.whatsappAvailable !== false } : undefined,
    role: asVendor ? 'vendor' : 'customer',
    actions: asVendor
      ? [...(BOOKING_TRANSITIONS[b.status] || []).map((s) => ({ requested: null, accepted: 'accept', declined: 'decline', completed: 'complete', cancelled: 'cancel' })[s]).filter(Boolean), ...(b.status === 'completed' && !paid ? ['mark-paid'] : [])]
      : [...(['requested', 'accepted'].includes(b.status) ? ['cancel'] : []), ...(['accepted', 'completed'].includes(b.status) && (b.payment?.status || 'unpaid') === 'unpaid' && v2 && b.payablePaise >= 100 ? ['pay'] : [])],
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

/** Today's date in India (YYYY-MM-DD); bookings are made in local days. */
const indiaToday = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function bookService(req, res) {
  if (req.user.accountType === 'vendor') throw forbidden('Vendor accounts cannot book services. Use a member account to book.', 'MEMBER_ONLY');
  const offer = await ServiceOffer.findOne({ _id: req.valid.params.id, moderationStatus: 'approved', status: 'active' }).lean();
  if (!offer) throw notFound('Service');
  if (offer.visibility === 'society' && String(await approvedSocietyOf(req.user._id)) !== String(offer.society)) throw notFound('Service');
  if (String(offer.provider) === String(req.user._id)) throw badRequest('You cannot book your own service');
  const { applyDiscount, useWallet, ...b } = req.valid.body;
  if (b.preferredDate < indiaToday()) throw badRequest('Choose today or a later date');
  if (b.preferredDate > indiaToday(BOOKING_MAX_DAYS_AHEAD)) throw badRequest(`Bookings can be made up to ${BOOKING_MAX_DAYS_AHEAD} days ahead`);
  if (await ServiceBooking.exists({ offer: offer._id, customer: req.user._id, status: { $in: ['requested', 'accepted'] } })) {
    throw conflict('You already have an open booking for this service.', 'BOOKING_EXISTS');
  }
  // Price from the vendor's CURRENT rates (never from the client), snapshotted on the booking.
  const rates = await VendorProfile.findOne({ user: offer.provider }).select('commissionBps memberDiscountBps').lean();
  const p = offerPricing(offer.pricePaise, offer.priceType, rates);
  if (applyDiscount && !(p.discountPaise > 0)) throw conflict('There is no discount on this service.', 'NO_DISCOUNT');
  const discountPaise = applyDiscount ? p.discountPaise : 0;
  if (useWallet && p.memberPricePaise == null) throw conflict('The wallet can be used only on services with a fixed price.', 'WALLET_NOT_ALLOWED');
  const w = useWallet ? await takeWallet(req.user, p.memberPricePaise - discountPaise) : NO_WALLET;
  let booking;
  try {
  booking = await ServiceBooking.create({
    pricingVersion: 2,
    vendorPricePaise: p.vendorPricePaise ?? undefined,
    commissionBps: p.commissionBps,
    commissionPaise: p.commissionPaise ?? undefined,
    memberPricePaise: p.memberPricePaise ?? undefined,
    discountBps: applyDiscount ? p.discountBps : 0,
    discountPaise,
    walletPaise: w.usedPaise,
    walletLapsedPaise: w.lapsedPaise,
    payablePaise: p.memberPricePaise != null ? p.memberPricePaise - discountPaise - w.usedPaise : undefined,
    offer: offer._id,
    vendor: offer.provider,
    customer: req.user._id,
    offerTitle: offer.title,
    priceType: offer.priceType,
    pricePaise: p.memberPricePaise ?? undefined,
    ...b,
    customerName: req.user.name,
    customerPhone: req.user.phone,
    timeline: [{ status: 'requested', by: req.user._id }],
  });
  } catch (err) {
    await giveWalletBack(req.user._id, w);
    throw err;
  }
  await recordWalletUse(req.user._id, 'booking', booking._id, w, offer.title);
  notifyUsers([offer.provider], { type: 'booking', title: 'New booking request', body: `${req.user.name || 'A customer'} booked "${offer.title}" for ${b.preferredDate}.`, route: 'VendorBookings', id: String(booking._id) }).catch(() => {});
  const full = await ServiceBooking.findById(booking._id).populate(bookingPopulate).lean();
  res.status(201).json(presentBooking(full, req.user._id));
}

const bookingStatusQuery = pageQuery.extend({ status: z.enum([...Object.keys(BOOKING_TRANSITIONS), 'open']).optional() });
const bookingStatusFilter = (s) => (s === 'open' ? { $in: ['requested', 'accepted'] } : s);

async function myServiceBookings(req, res) {
  const q = req.valid.query;
  const filter = { customer: req.user._id };
  if (q.status) filter.status = bookingStatusFilter(q.status);
  const page = await pagedFind(ServiceBooking, filter, q, { populate: bookingPopulate });
  res.json({ ...page, items: page.items.map((b) => presentBooking(b, req.user._id)) });
}

async function cancelMyServiceBooking(req, res) {
  const b = await ServiceBooking.findOneAndUpdate(
    { _id: req.valid.params.id, customer: req.user._id, status: { $in: ['requested', 'accepted'] } },
    { $set: { status: 'cancelled' }, $push: { timeline: { status: 'cancelled', note: req.valid.body?.note || 'Cancelled by customer', by: req.user._id } } },
    { returnDocument: 'after' },
  ).populate(bookingPopulate);
  if (!b) {
    if (await ServiceBooking.exists({ _id: req.valid.params.id, customer: req.user._id })) throw conflict('This booking can no longer be cancelled.', 'INVALID_TRANSITION');
    throw notFound('Booking');
  }
  notifyUsers([b.vendor], { type: 'booking', title: 'Booking cancelled', body: `${b.customerName || 'The customer'} cancelled "${b.offerTitle}".`, route: 'VendorBookings', id: String(b._id) }).catch(() => {});
  if (await refundWallet('booking', b._id)) b.walletRefundedAt = new Date();
  if (b.payment?.status === 'paid' && b.payment.method === 'online') {
    await refundServiceBooking(b._id, 'Cancelled by customer');
    return res.json(presentBooking(await ServiceBooking.findById(b._id).populate(bookingPopulate).lean(), req.user._id));
  }
  res.json(presentBooking(b.toObject(), req.user._id));
}

async function vendorBookings(req, res) {
  const q = req.valid.query;
  const filter = { vendor: req.user._id };
  if (q.status) filter.status = bookingStatusFilter(q.status);
  const page = await pagedFind(ServiceBooking, filter, q, { populate: bookingPopulate });
  res.json({ ...page, items: page.items.map((b) => presentBooking(b, req.user._id)) });
}

async function vendorBooking(req, res) {
  const b = await ServiceBooking.findOne({ _id: req.valid.params.id, vendor: req.user._id }).populate(bookingPopulate).lean();
  if (!b) throw notFound('Booking');
  res.json(presentBooking(b, req.user._id));
}

const BOOKING_ACTIONS = { accept: 'accepted', decline: 'declined', complete: 'completed', cancel: 'cancelled' };
const BOOKING_MESSAGES = { accepted: 'accepted your booking', declined: 'declined your booking', completed: 'marked your booking as done', cancelled: 'cancelled your booking' };

/** Vendor moves a booking along. The status guard in the update makes concurrent clicks safe. */
async function vendorBookingAction(req, res) {
  const to = BOOKING_ACTIONS[req.params.action];
  if (!to) throw notFound('Action');
  const from = Object.keys(BOOKING_TRANSITIONS).filter((s) => BOOKING_TRANSITIONS[s].includes(to));
  const note = req.valid.body?.note;
  const b = await ServiceBooking.findOneAndUpdate(
    { _id: req.valid.params.id, vendor: req.user._id, status: { $in: from } },
    { $set: { status: to }, $push: { timeline: { status: to, note, by: req.user._id } } },
    { returnDocument: 'after' },
  ).populate(bookingPopulate);
  if (!b) {
    const cur = await ServiceBooking.findOne({ _id: req.valid.params.id, vendor: req.user._id }).select('status').lean();
    if (!cur) throw notFound('Booking');
    throw conflict(`This booking is ${cur.status} and cannot be ${to}.`, 'INVALID_TRANSITION');
  }
  notifyUsers([b.customer], { type: 'booking', title: `Booking ${to}`, body: `${req.user.name || 'The vendor'} ${BOOKING_MESSAGES[to]} for "${b.offerTitle}".${note ? ` ${note}` : ''}`, route: 'MyServiceBookings', id: String(b._id) }).catch(() => {});
  if (['cancelled', 'declined'].includes(to)) await refundWallet('booking', b._id);
  if (['cancelled', 'declined'].includes(to) && b.payment?.status === 'paid' && b.payment.method === 'online') {
    await refundServiceBooking(b._id, `Booking ${to} by the vendor`);
    return res.json(presentBooking(await ServiceBooking.findById(b._id).populate(bookingPopulate).lean(), req.user._id));
  }
  res.json(presentBooking(b.toObject(), req.user._id));
}

/** Cash received in person after the job. Recorded once and never changed; the audit log keeps who and when. */
async function markBookingPaid(req, res) {
  const { amountPaise, note } = req.valid.body;
  const now = new Date();
  const snap = await ServiceBooking.findOne({ _id: req.valid.params.id, vendor: req.user._id }).select('pricingVersion memberPricePaise commissionPaise discountPaise walletPaise payablePaise commissionBps').lean();
  if (!snap) throw notFound('Booking');
  // ₹0 is only right when the member's wallet covered the whole price.
  if (amountPaise === 0 && !(snap.pricingVersion === 2 && snap.payablePaise === 0)) throw badRequest('Enter the amount you received.');
  const commissionBps = snap.commissionBps || 0;
  let walletPaise = 0;
  let discountPaise;
  let commissionPaise;
  let grossPaise;
  if (snap.pricingVersion !== 2) {
    // Booked before per-vendor pricing: the old rule (commission on cash + discount) keeps old numbers consistent.
    discountPaise = snap.discountPaise || 0;
    grossPaise = amountPaise + discountPaise;
    commissionPaise = Math.round((grossPaise * commissionBps) / 10_000);
  } else if (snap.memberPricePaise == null) {
    // "Price on request": the vendor records the amount; NIVASA's commission comes out of it, no discount.
    discountPaise = 0;
    grossPaise = amountPaise;
    commissionPaise = Math.round((amountPaise * commissionBps) / 10_000);
  } else {
    // Listed price: commission, discount and wallet were fixed when the member booked.
    discountPaise = snap.discountPaise || 0;
    walletPaise = snap.walletPaise || 0;
    grossPaise = amountPaise + discountPaise + walletPaise;
    commissionPaise = snap.commissionPaise || 0;
  }
  const { netToPlatformPaise, vendorEarningsPaise, platformOwesVendorPaise } = settle({ amountPaise, commissionPaise, discountPaise, walletPaise });
  const share = await subAdminShareFor(req.user._id, netToPlatformPaise);
  const b = await ServiceBooking.findOneAndUpdate(
    { _id: req.valid.params.id, vendor: req.user._id, status: 'completed', 'payment.status': { $ne: 'paid' } },
    {
      $set: { payment: { status: 'paid', method: 'cash', amountPaise, paidAt: now, markedBy: req.user._id, note, discountPaise, walletPaise, grossPaise, commissionBps, commissionPaise, netToPlatformPaise, vendorEarningsPaise, platformOwesVendorPaise, ...share } },
      $push: { timeline: { status: 'paid', note: `Paid in cash: ₹${(amountPaise / 100).toFixed(2)}`, by: req.user._id, at: now } },
    },
    { returnDocument: 'after' },
  ).populate(bookingPopulate);
  if (!b) {
    const cur = await ServiceBooking.findOne({ _id: req.valid.params.id, vendor: req.user._id }).select('status payment').lean();
    if (!cur) throw notFound('Booking');
    if (cur.payment?.status === 'paid') throw conflict('This booking is already marked as paid.', 'ALREADY_PAID');
    throw conflict('Mark the job as done before recording payment.', 'INVALID_TRANSITION');
  }
  await audit(req, { action: 'vendor.booking_paid_cash', targetType: 'ServiceBooking', targetId: b._id, summary: `₹${(amountPaise / 100).toFixed(2)} cash for "${b.offerTitle}" · commission ₹${(commissionPaise / 100).toFixed(2)} · member discount ₹${(discountPaise / 100).toFixed(2)}${walletPaise ? ` · member wallet ₹${(walletPaise / 100).toFixed(2)}` : ''} · vendor ₹${(vendorEarningsPaise / 100).toFixed(2)}` });
  notifyUsers([b.customer], { type: 'payment', title: 'Payment recorded', body: `${req.user.name || 'The vendor'} recorded ₹${(amountPaise / 100).toFixed(2)} received in cash for "${b.offerTitle}".`, route: 'MyServiceBookings', id: String(b._id) }).catch(() => {});
  res.json(presentBooking(b.toObject(), req.user._id));
}

// ---------- settlement ----------
/** Net to NIVASA of one recorded payment, and the vendor's earnings (= cash − net) — also for old bookings. */
const NET_EXPR = { $ifNull: ['$payment.netToPlatformPaise', { $subtract: [{ $ifNull: ['$payment.commissionPaise', 0] }, { $ifNull: ['$payment.discountPaise', 0] }] }] };
const VENDOR_EARNINGS_EXPR = { $ifNull: ['$payment.vendorEarningsPaise', { $subtract: ['$payment.amountPaise', NET_EXPR] }] };
/** $group stage summing recorded payments: cash received, member discounts, commission, net to NIVASA, vendor earnings. */
const SETTLEMENT_GROUP = { _id: null, n: { $sum: 1 }, cash: { $sum: '$payment.amountPaise' }, discount: { $sum: { $ifNull: ['$payment.discountPaise', 0] } }, wallet: { $sum: { $ifNull: ['$payment.walletPaise', 0] } }, owes: { $sum: { $ifNull: ['$payment.platformOwesVendorPaise', 0] } }, commission: { $sum: { $ifNull: ['$payment.commissionPaise', 0] } }, net: { $sum: NET_EXPR }, vendor: { $sum: VENDOR_EARNINGS_EXPR } };
/**
 * Earnings from PAID service bookings (fixed at "mark paid"): cash collected, NIVASA commission, member discounts
 * given back (out of the commission), NIVASA's net (commission − discounts) and the vendor's earnings (cash − net).
 * Dates are India time; `to` is inclusive.
 */
const EARNINGS_GROUP = {
  n: { $sum: 1 },
  gross: { $sum: { $ifNull: ['$payment.grossPaise', '$payment.amountPaise'] } },
  cash: { $sum: '$payment.amountPaise' },
  commission: { $sum: { $ifNull: ['$payment.commissionPaise', 0] } },
  discount: { $sum: { $ifNull: ['$payment.discountPaise', 0] } },
  wallet: { $sum: { $ifNull: ['$payment.walletPaise', 0] } },
  owes: { $sum: { $ifNull: ['$payment.platformOwesVendorPaise', 0] } },
  net: { $sum: NET_EXPR },
  vendor: { $sum: VENDOR_EARNINGS_EXPR },
};
const presentEarnings = (g) => ({
  paidJobs: g?.n || 0,
  grossPaise: g?.gross || 0,
  cashCollectedPaise: g?.cash || 0,
  commissionPaise: g?.commission || 0,
  memberDiscountsPaise: g?.discount || 0,
  // Member wallets used (NIVASA pays them) and what NIVASA still owes vendors because of them.
  memberWalletPaise: g?.wallet || 0,
  platformOwesVendorsPaise: g?.owes || 0,
  vendorEarningsPaise: g?.vendor || 0,
  platformNetPaise: g?.net || 0,
});

function earningsMatch(query, base = {}) {
  const match = { ...base, 'payment.status': 'paid' };
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const from = day.test(String(query.from || '')) ? istDate(query.from) : null;
  const to = day.test(String(query.to || '')) ? new Date(istDate(query.to).getTime() + 86400_000) : null;
  if (from && to && from >= to) throw badRequest('“From” must be on or before “To”.');
  if (from || to) match['payment.paidAt'] = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
  return { match, range: { from: from ? query.from : null, to: to ? query.to : null } };
}

const presentEarningItem = (b, withVendor) => ({
  _id: b._id,
  offerTitle: b.offerTitle,
  customer: { name: b.customer?.name || null },
  ...(withVendor ? { vendor: { _id: b.vendor?._id, name: b.vendor?.name || null } } : {}),
  paidAt: b.payment?.paidAt || null,
  listPricePaise: b.pricePaise ?? null,
  vendorPricePaise: b.pricingVersion === 2 ? (b.vendorPricePaise ?? null) : (b.pricePaise ?? null),
  memberPricePaise: b.pricingVersion === 2 ? (b.memberPricePaise ?? null) : (b.pricePaise ?? null),
  commissionPercent: (b.payment?.commissionBps || 0) / 100,
  ...settlementOf(b.payment),
});

async function earningsReport(req, base, { withVendors }) {
  const { match, range } = earningsMatch(req.query, base);
  const month = { $dateToString: { format: '%Y-%m', date: '$payment.paidAt', timezone: '+05:30' } };
  const q = { ...req.valid.query, sort: '-payment.paidAt' };
  const [totals, months, page, vendors, pTotals, pMonths, pVendors] = await Promise.all([
    ServiceBooking.aggregate([{ $match: match }, { $group: { _id: null, ...EARNINGS_GROUP } }]),
    ServiceBooking.aggregate([{ $match: match }, { $group: { _id: month, ...EARNINGS_GROUP } }, { $sort: { _id: -1 } }, { $limit: 24 }]),
    pagedFind(ServiceBooking, match, q, { sortable: ['payment.paidAt'], populate: [{ path: 'customer', select: 'name' }, ...(withVendors ? [{ path: 'vendor', select: 'name' }] : [])] }),
    withVendors
      ? ServiceBooking.aggregate([{ $match: match }, { $group: { _id: '$vendor', ...EARNINGS_GROUP } }])
      : Promise.resolve(null),
    // Product orders (skills/vendor-products): same settlement fields on order.payment.
    ProductOrder.aggregate([{ $match: match }, { $group: { _id: null, ...EARNINGS_GROUP } }]),
    ProductOrder.aggregate([{ $match: match }, { $group: { _id: month, ...EARNINGS_GROUP } }]),
    withVendors ? ProductOrder.aggregate([{ $match: match }, { $group: { _id: '$vendor', ...EARNINGS_GROUP } }]) : Promise.resolve(null),
  ]);
  const serviceTotals = totals[0];
  totals[0] = mergeEarningGroups([totals[0], pTotals[0]].filter(Boolean))[0];
  const mergedMonths = mergeEarningGroups([...months, ...pMonths]).sort((a, b) => String(b._id).localeCompare(String(a._id))).slice(0, 24);
  months.splice(0, months.length, ...mergedMonths);
  if (vendors) {
    const merged = mergeEarningGroups([...vendors, ...(pVendors || [])]).sort((a, b) => b.commission - a.commission || b.gross - a.gross).slice(0, 10);
    vendors.splice(0, vendors.length, ...merged);
  }
  let topVendors;
  if (vendors) {
    const [users, profiles] = await Promise.all([User.find({ _id: { $in: vendors.map((v) => v._id) } }).select('name').lean(), VendorProfile.find({ user: { $in: vendors.map((v) => v._id) } }).select('user businessName').lean()]);
    const name = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
    const biz = Object.fromEntries(profiles.map((p) => [String(p.user), p.businessName]));
    topVendors = vendors.map((v) => ({ vendor: { _id: v._id, name: name[String(v._id)] || null, businessName: biz[String(v._id)] || null }, ...presentEarnings(v) }));
  }
  return {
    range,
    totals: presentEarnings(totals[0]),
    breakdown: { services: presentEarnings(serviceTotals), products: presentEarnings(pTotals[0]) },
    months: months.map((m) => ({ month: m._id, ...presentEarnings(m) })),
    ...(topVendors ? { topVendors } : {}),
    ...page,
    items: page.items.map((b) => presentEarningItem(b, withVendors)),
  };
}

/** Sum $group rows (EARNINGS_GROUP fields) that share an _id. */
function mergeEarningGroups(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = String(r._id);
    const cur = map.get(k) || { _id: r._id, n: 0, gross: 0, cash: 0, commission: 0, discount: 0, wallet: 0, owes: 0, net: 0, vendor: 0 };
    for (const f of ['n', 'gross', 'cash', 'commission', 'discount', 'wallet', 'owes', 'net', 'vendor']) cur[f] += r[f] || 0;
    map.set(k, cur);
  }
  return [...map.values()];
}

async function vendorEarnings(req, res) {
  res.json(await earningsReport(req, { vendor: req.user._id }, { withVendors: false }));
}

async function platformEarnings(req, res) {
  const base = isObjectId(req.query.vendorId) ? { vendor: new mongoose.Types.ObjectId(req.query.vendorId) } : {};
  res.json(await earningsReport(req, base, { withVendors: true }));
}

const presentSettlement = (g) => ({ paidBookings: g?.n || 0, cashCollectedPaise: g?.cash || 0, memberDiscountsPaise: g?.discount || 0, memberWalletPaise: g?.wallet || 0, platformOwesVendorPaise: g?.owes || 0, commissionPaise: g?.commission || 0, netToPlatformPaise: g?.net || 0, vendorEarningsPaise: g?.vendor || 0 });

/** Service bookings with their pricing snapshot and settlement (cash, commission, member discount, net, vendor), plus totals. */
async function listServiceBookingsPlatform(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (isObjectId(req.query.vendorId)) filter.vendor = new mongoose.Types.ObjectId(req.query.vendorId);
  if (Object.keys(BOOKING_TRANSITIONS).includes(req.query.status)) filter.status = req.query.status;
  if (req.query.paid === 'true') filter['payment.status'] = 'paid';
  if (req.query.paid === 'false') filter['payment.status'] = { $ne: 'paid' };
  const [page, totals] = await Promise.all([
    pagedFind(ServiceBooking, filter, q, { populate: [{ path: 'vendor', select: 'name' }, { path: 'customer', select: 'name' }] }),
    // Totals are for recorded payments only, so an unpaid-only view has none.
    req.query.paid === 'false' ? Promise.resolve([]) : ServiceBooking.aggregate([{ $match: { ...filter, 'payment.status': 'paid' } }, { $group: SETTLEMENT_GROUP }]),
  ]);
  res.json({
    ...page,
    totals: presentSettlement(totals[0]),
    items: page.items.map((b) => ({
      _id: b._id,
      offerTitle: b.offerTitle,
      status: b.status,
      preferredDate: b.preferredDate,
      vendor: { _id: b.vendor?._id, name: b.vendor?.name || null },
      customer: { name: b.customer?.name || null },
      listPricePaise: b.pricePaise ?? null,
      vendorPricePaise: b.pricingVersion === 2 ? (b.vendorPricePaise ?? null) : (b.pricePaise ?? null),
      memberPricePaise: b.pricingVersion === 2 ? (b.memberPricePaise ?? null) : (b.pricePaise ?? null),
      discountPaise: b.discountPaise || 0,
      payablePaise: b.pricingVersion === 2 ? (b.payablePaise ?? null) : b.pricePaise != null ? b.pricePaise - (b.discountPaise || 0) : null,
      commissionPercent: (b.commissionBps || 0) / 100,
      commissionPaise: b.pricingVersion === 2 ? (b.commissionPaise ?? null) : null,
      payment: { status: b.payment?.status || 'unpaid', amountPaise: b.payment?.amountPaise ?? null, paidAt: b.payment?.paidAt || null, ...(b.payment?.status === 'paid' ? settlementOf(b.payment) : {}) },
      createdAt: b.createdAt,
    })),
  });
}

// ---------- ads (boost) ----------
const SPONSORED_MAX = 5;

/** Listings with a running ad for this kind and location (ads target a city; no city known → all running ads). */
async function sponsoredListingIds(kind, city) {
  const now = new Date();
  const filter = { kind, status: 'approved', startsAt: { $lte: now }, endsAt: { $gt: now } };
  if (city) filter.city = new RegExp(`^${escapeRegex(city.trim())}$`, 'i');
  const ads = await AdCampaign.find(filter).sort({ startsAt: 1 }).select('listing').limit(50).lean();
  return ads.map((a) => a.listing);
}

/** Running sponsored listings that also match the browse filters (the listing's own city is not a filter: the ad's is). */
async function sponsoredMatches(Model, kind, filter, city, populate) {
  const ids = await sponsoredListingIds(kind, city);
  if (!ids.length) return [];
  const { city: _ownCity, ...rest } = filter;
  const found = await Model.find({ ...rest, _id: { $in: ids } }).populate(populate).lean();
  const order = new Map(ids.map((id, i) => [String(id), i]));
  return found.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id))).slice(0, SPONSORED_MAX);
}

const LISTING_LIVE = { property: { availability: 'available' }, service: { status: 'active' } };

function presentAd(a, listing) {
  return {
    _id: a._id,
    kind: a.kind,
    listingId: a.listing,
    listingTitle: a.listingTitle,
    city: a.city,
    area: a.area || null,
    days: a.days,
    status: adPhase(a),
    reviewNote: a.reviewNote || null,
    reviewedAt: a.reviewedAt || null,
    startsAt: a.startsAt || null,
    endsAt: a.endsAt || null,
    createdAt: a.createdAt,
    listing: listing ? { _id: listing._id, title: listing.title, city: listing.city, photo: presentMedia(listing.photos)[0] || null, moderationStatus: listing.moderationStatus } : null,
  };
}

/** Loads the listings behind a page of ads (two kinds, two queries). */
async function adListings(ads, populateExtra = []) {
  const out = new Map();
  for (const kind of AD_KINDS) {
    const ids = ads.filter((a) => a.kind === kind).map((a) => a.listing);
    if (!ids.length) continue;
    const rows = await LISTING_MODELS[kind].find({ _id: { $in: ids } }).populate([{ path: 'photos' }, ...populateExtra]).lean();
    rows.forEach((r) => out.set(String(r._id), r));
  }
  return out;
}

async function createAd(req, res) {
  await assertListingVendor(req.user);
  const { kind, listingId, city, area, days } = req.valid.body;
  const options = await adDayOptions();
  if (!options.includes(days)) throw badRequest(`Choose one of: ${options.join(', ')} days`);
  const l = await LISTING_MODELS[kind].findOne({ _id: listingId, [LISTING_OWNER[kind]]: req.user._id }).lean();
  if (!l) throw notFound('Listing');
  const live = Object.entries(LISTING_LIVE[kind]).every(([k, v]) => l[k] === v);
  if (l.moderationStatus !== 'approved' || !live) throw new AppError(400, 'LISTING_NOT_LIVE', 'Only approved, live listings can be boosted.');
  const now = new Date();
  if (await AdCampaign.exists({ listing: l._id, $or: [{ status: 'pending' }, { status: 'approved', endsAt: { $gt: now } }] })) {
    throw conflict('This listing already has a boost under review or running.', 'AD_EXISTS');
  }
  const ad = await AdCampaign.create({ vendor: req.user._id, kind, listing: l._id, listingTitle: l.title, city, area, days });
  res.status(201).json(presentAd(ad.toObject(), l));
}

async function myAds(req, res) {
  const q = req.valid.query;
  const page = await pagedFind(AdCampaign, { vendor: req.user._id }, q);
  const listings = await adListings(page.items);
  res.json({ ...page, items: page.items.map((a) => presentAd(a, listings.get(String(a.listing)))) });
}

/** Vendor withdraws a pending request or stops a running ad early. */
async function cancelAd(req, res) {
  const now = new Date();
  const ad = await AdCampaign.findOne({ _id: req.valid.params.id, vendor: req.user._id });
  if (!ad) throw notFound('Ad');
  const phase = adPhase(ad, now);
  if (!['pending', 'active'].includes(phase)) throw conflict(`This ad is ${phase} and cannot be cancelled.`, 'INVALID_TRANSITION');
  ad.status = 'cancelled';
  if (phase === 'active') ad.endsAt = now;
  await ad.save();
  res.json(presentAd(ad.toObject()));
}

// ---------- platform: vendors & ads ----------
async function listVendors(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (KYC_STATUSES.includes(req.query.kycStatus)) filter.kycStatus = req.query.kycStatus;
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const users = await User.find({ accountType: 'vendor', $or: [{ name: rx }, { phone: new RegExp(escapeRegex(q.q)) }] }).select('_id').limit(200).lean();
    filter.$or = [{ businessName: rx }, { user: { $in: users.map((u) => u._id) } }];
  }
  const page = await pagedFind(VendorProfile, filter, q, { sortable: ['createdAt', 'submittedAt', 'businessName'], defaultSort: '-submittedAt', populate: [{ path: 'createdBy', select: 'name platformRole' }, { path: 'user', select: 'name phone status createdAt' }, { path: 'logo' }] });
  res.json({
    ...page,
    items: page.items.map((p) => ({
      _id: p.user?._id,
      profileId: p._id,
      name: p.user?.name || null,
      phone: maskPhone(p.user?.phone),
      status: p.user?.status,
      businessName: p.businessName || null,
      shopName: p.shopName || null,
      shopLogoUrl: logoOut(p.logo)?.url || null,
      city: p.city || null,
      kycStatus: p.kycStatus,
      submittedAt: p.submittedAt || null,
      reviewedAt: p.reviewedAt || null,
      pricing: presentRates(p),
      addedBy: p.createdBy?._id ? { _id: p.createdBy._id, name: p.createdBy.name || null, role: p.createdBy.platformRole } : null,
      createdAt: p.user?.createdAt || p.createdAt,
    })),
  });
}

async function vendorUser(id) {
  const user = await User.findOne({ _id: id, accountType: 'vendor' }).select('name phone email status createdAt lastLoginAt').lean();
  if (!user) throw notFound('Vendor');
  return user;
}

// ======================= Master Admin: add vendors + KYC on their behalf (skills/admin-vendor-onboarding) =======================
/** KYC fields shared by "Add vendor" and "Edit KYC details" (same rules as the vendor's own form, minus consent). */
const adminKycFields = {
  businessName: text(120, 2),
  businessType: z.enum(['individual', 'business']).default('individual'),
  lineOfBusiness: z.enum(CF_LINES_OF_BUSINESS, { error: 'Choose the line of business from the list' }).optional(),
  gstin: z.string().trim().toUpperCase().regex(GSTIN_RX, 'Enter a valid 15-character GSTIN, e.g. 27ABCDE1234F1Z5').optional(),
  city: text(80, 2),
  address: optText(300),
  pan: z.string().trim().toUpperCase().regex(PAN_RX, 'Enter a valid PAN, e.g. ABCDE1234F'),
  aadhaar: z.string().transform(digitsOnly).refine((v) => /^[2-9]\d{11}$/.test(v) && verhoeffValid(v), 'Enter a valid 12-digit Aadhaar number'),
  bankAccountHolder: text(120, 2),
  bankAccountNumber: z.string().transform(digitsOnly).refine((v) => /^\d{9,18}$/.test(v), 'Enter a valid bank account number (9 to 18 digits)'),
  bankIfsc: z.string().trim().toUpperCase().regex(IFSC_RX, 'Enter a valid IFSC, e.g. SBIN0001234'),
  bankName: optText(120),
  panPhoto: objectId,
  aadhaarFront: objectId,
  aadhaarBack: objectId,
};
const adminKycBody = z
  .object({
    ...adminKycFields,
    // The admin confirms the vendor agreed to KYC verification (the vendor isn't the one tapping "I agree").
    vendorConsent: z.boolean().refine((v) => v === true, 'Confirm that the vendor agreed to KYC verification'),
    approve: z.boolean().default(false),
  })
  .strict();
const adminVendorCreate = z
  .object({
    name: text(120, 2),
    phone,
    email,
    password: z.string().min(10, 'Password must be at least 10 characters').max(200),
    shopName: text(80, 2).optional(),
    logoId: objectId.optional(),
    location: geoInput.optional(),
    commissionPercent: percent2.optional(),
    memberDiscountPercent: percent2.optional(),
    kyc: adminKycBody.optional(),
  })
  .strict();

/** Applies (encrypted) KYC details to a profile. Documents must be uploads made by this admin (purpose kyc). */
async function applyAdminKyc(req, profile, vendorUserId, k) {
  if (!env.kycKey) throw unavailable('Vendor verification is not set up on this server yet (KYC_ENCRYPTION_KEY).', 'KYC_UNAVAILABLE');
  assertGstinMatchesPan(k.gstin, k.pan);
  const docs = KYC_DOCS.map((d) => k[d]);
  if (new Set(docs.map(String)).size !== docs.length) throw badRequest('Upload a separate photo for PAN, Aadhaar front and Aadhaar back');
  // Accept files the admin uploaded now, or the ones already on this vendor's profile.
  const own = await UploadedMedia.find({ _id: { $in: docs }, purpose: 'kyc', owner: { $in: [req.user._id, vendorUserId] } }).select('_id').lean();
  if (own.length !== docs.length) throw badRequest('One or more KYC documents are invalid — upload them again');
  const now = new Date();
  Object.assign(profile, {
    businessName: k.businessName,
    businessType: k.businessType,
    lineOfBusiness: k.lineOfBusiness ?? profile.lineOfBusiness,
    gstin: k.gstin,
    city: k.city,
    address: k.address,
    panEnc: encryptKyc(k.pan),
    panLast4: k.pan.slice(-4),
    aadhaarEnc: encryptKyc(k.aadhaar),
    aadhaarLast4: k.aadhaar.slice(-4),
    bankAccountHolder: k.bankAccountHolder,
    bankAccountEnc: encryptKyc(k.bankAccountNumber),
    bankAccountLast4: k.bankAccountNumber.slice(-4),
    bankIfsc: k.bankIfsc,
    bankName: k.bankName,
    panPhoto: k.panPhoto,
    aadhaarFront: k.aadhaarFront,
    aadhaarBack: k.aadhaarBack,
    consentAt: now,
    kycStatus: k.approve ? 'approved' : 'pending',
    kycNote: k.approve ? undefined : 'Submitted by NIVASA admin',
    submittedAt: now,
    kycSubmittedBy: req.user._id,
    reviewedBy: k.approve ? req.user._id : undefined,
    reviewedAt: k.approve ? now : undefined,
  });
  return docs;
}

/** After the profile is saved: the documents now belong to the vendor (private, purpose kyc). */
const handOverKycDocs = (docs, vendorUserId, profileId) => UploadedMedia.updateMany({ _id: { $in: docs } }, { owner: vendorUserId, attachedTo: `VendorProfile:${profileId}` });

/** Master Admin (or a sub-admin with vendors.manage) creates a vendor account with shop, rates and optional KYC. */
/**
 * Sub-admins add vendors and type in KYC, but the owner alone sets NIVASA's rates and approves KYC (approval creates
 * the Cashfree payout account). Checked on the server; the panel hides those controls for sub-admins.
 */
function assertOwnerOnly(req, what) {
  if (req.user?.platformRole !== 'super_admin') throw forbidden(`Only the platform owner can ${what}.`, 'OWNER_ONLY');
}

async function createVendorByAdmin(req, res) {
  const b = req.valid.body;
  if (b.commissionPercent !== undefined || b.memberDiscountPercent !== undefined) assertOwnerOnly(req, 'set a vendor’s commission and member discount');
  if (b.kyc?.approve) assertOwnerOnly(req, 'approve KYC (it creates the Cashfree payout account)');
  validatePasswordStrength(b.password);
  if (await User.exists({ phone: b.phone })) throw conflict('An account with this mobile number already exists.', 'ACCOUNT_EXISTS');
  if (await User.exists({ email: b.email })) throw conflict('An account with this email already exists.', 'EMAIL_EXISTS');
  if (b.logoId && !(await UploadedMedia.exists({ _id: b.logoId, owner: req.user._id, purpose: 'vendor_logo' }))) throw badRequest('Upload the shop logo again');
  const user = await User.create({ phone: b.phone, email: b.email, name: b.name, accountType: 'vendor', passwordHash: await hashPassword(b.password), status: 'active' });
  try {
    const profile = new VendorProfile({
      user: user._id,
      businessName: b.kyc?.businessName || b.shopName || b.name,
      ...(b.shopName ? { shopName: b.shopName } : {}),
      ...(b.logoId ? { logo: b.logoId } : {}),
      ...locationFields(b.location),
      commissionBps: Math.round((b.commissionPercent || 0) * 100),
      memberDiscountBps: Math.round((b.memberDiscountPercent || 0) * 100),
      createdBy: req.user._id,
    });
    const kycDocs = b.kyc ? await applyAdminKyc(req, profile, user._id, b.kyc) : null;
    await profile.save();
    if (kycDocs) await handOverKycDocs(kycDocs, user._id, profile._id);
    if (b.logoId) await UploadedMedia.updateOne({ _id: b.logoId }, { owner: user._id, attachedTo: `VendorProfile:${user._id}` });
  } catch (err) {
    // Never leave a half-created vendor behind.
    await VendorProfile.deleteOne({ user: user._id });
    await User.deleteOne({ _id: user._id });
    throw err;
  }
  await audit(req, {
    action: 'platform.vendor_created',
    targetType: 'User',
    targetId: user._id,
    summary: `${b.shopName || b.name} · ${maskPhone(b.phone)}${b.kyc ? ` · KYC ${b.kyc.approve ? 'approved' : 'submitted'}` : ' · no KYC yet'}`,
    changes: { commissionPercent: b.commissionPercent || 0, memberDiscountPercent: b.memberDiscountPercent || 0 },
  });
  let payout = null;
  if (b.kyc?.approve && gatewayReady()) payout = await ensureVendorPayout(user._id).catch(() => null);
  const profile = await loadVendorProfile(user._id);
  res.status(201).json({ _id: user._id, name: user.name, phone: maskPhone(user.phone), email: user.email, profile: presentVendorProfile(profile, 900), pricing: presentRates(profile), payout: payout || presentPayout(profile), passwordLoginEnabled: env.RESIDENT_PASSWORD_LOGIN });
}

/** Admin fills in / replaces a vendor's KYC (not after approval — reject it first to change verified details). */
async function setVendorKycByAdmin(req, res) {
  if (req.valid.body.approve) assertOwnerOnly(req, 'approve KYC (it creates the Cashfree payout account)');
  const user = await vendorUser(req.valid.params.id);
  const p = (await VendorProfile.findOne({ user: user._id })) || new VendorProfile({ user: user._id });
  if (p.kycStatus === 'approved') throw conflict('This vendor’s KYC is approved. Reject it first to change verified details.', 'KYC_APPROVED');
  const kycDocs = await applyAdminKyc(req, p, user._id, req.valid.body);
  await p.save();
  await handOverKycDocs(kycDocs, user._id, p._id);
  await audit(req, { action: req.valid.body.approve ? 'platform.vendor_kyc_entered_approved' : 'platform.vendor_kyc_entered', targetType: 'User', targetId: user._id, summary: p.businessName });
  let payout = null;
  if (req.valid.body.approve) {
    notifyUsers([user._id], { type: 'vendor', title: 'KYC approved', body: 'You can now list properties, services and products.', route: 'VendorKyc' }).catch(() => {});
    if (gatewayReady()) payout = await ensureVendorPayout(user._id).catch(() => null);
  }
  const profile = await loadVendorProfile(user._id);
  res.json({ profile: presentVendorProfile(profile, 900), payout: payout || presentPayout(profile) });
}

/** KYC document / shop logo uploads by an admin, made before the vendor account exists (owner = the admin). */
async function adminVendorUpload(req, res) {
  if (!req.file) throw badRequest('Choose a file to upload');
  if (!['kyc', 'vendor_logo'].includes(req.body?.purpose)) throw badRequest('purpose must be kyc or vendor_logo');
  const media = await storeUpload(req.file, { owner: req.user._id, society: null, purpose: req.body.purpose });
  res.status(201).json({ _id: media._id, url: req.body.purpose === 'kyc' ? mediaUrl(media, 600) : mediaUrl(media), mimeType: media.mimeType, size: media.size, purpose: media.purpose });
}

// ---------- sub-admin activity (owner only) ----------
async function subAdminActivity(req, res) {
  const u = await User.findOne({ _id: req.valid.params.id, platformRole: 'sub_admin' }).select('name email').lean();
  if (!u) throw notFound('Partner');
  const filter = { actor: u._id };
  if (req.query.action) filter.action = new RegExp(`^${escapeRegex(String(req.query.action))}`);
  const page = await pagedFind(AuditLog, filter, req.valid.query, { select: '-hash', populate: [{ path: 'society', select: 'name' }] });
  const [vendorsAdded, kycEntered] = await Promise.all([AuditLog.countDocuments({ actor: u._id, action: 'platform.vendor_created' }), AuditLog.countDocuments({ actor: u._id, action: /^platform\.vendor_kyc_entered/ })]);
  res.json({ subAdmin: { _id: u._id, name: u.name, email: u.email }, counts: { vendorsAdded, kycEntered, total: page.total }, ...page });
}


async function getVendor(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const [profile, properties, services, bookings, ads] = await Promise.all([
    loadVendorProfile(user._id),
    PropertyListing.countDocuments({ owner: user._id, moderationStatus: { $ne: 'removed' } }),
    ServiceOffer.countDocuments({ provider: user._id, moderationStatus: { $ne: 'removed' } }),
    ServiceBooking.countDocuments({ vendor: user._id }),
    AdCampaign.countDocuments({ vendor: user._id }),
  ]);
  const settled = await ServiceBooking.aggregate([{ $match: { vendor: user._id, 'payment.status': 'paid' } }, { $group: SETTLEMENT_GROUP }]);
  const addedBy = profile?.createdBy ? await User.findById(profile.createdBy).select('name platformRole').lean().then((u) => (u ? { _id: u._id, name: u.name || null, role: u.platformRole } : null)) : null;
  // Sub-admin share (skills/subadmin-earnings): only for vendors a sub-admin added; seen by the owner and that sub-admin.
  let subAdminShare = null;
  if (addedBy?.role === 'sub_admin' && (req.user.platformRole === 'super_admin' || String(req.user._id) === String(addedBy._id))) {
    const m = { $match: { vendor: user._id, 'payment.subAdmin': addedBy._id, 'payment.status': 'paid' } };
    const g = { $group: { _id: null, s: { $sum: '$payment.subAdminSharePaise' } } };
    const [sb, so] = await Promise.all([ServiceBooking.aggregate([m, g]), ProductOrder.aggregate([m, g])]);
    subAdminShare = { subAdmin: { _id: addedBy._id, name: addedBy.name }, sharePercent: (profile.subAdminShareBps || 0) / 100, earnedPaise: (sb[0]?.s || 0) + (so[0]?.s || 0) };
  }
  res.json({
    subAdminShare,
    settlement: presentSettlement(settled[0]),
    user: { _id: user._id, name: user.name, phone: maskPhone(user.phone), email: user.email ? maskEmail(user.email) : null, hasEmail: Boolean(user.email), status: user.status, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt },
    profile: presentVendorProfile(profile, 900),
    pricing: presentRates(profile),
    counts: { properties, services, bookings, ads, products: await Product.countDocuments({ vendor: user._id, moderationStatus: { $ne: 'removed' } }), orders: await ProductOrder.countDocuments({ vendor: user._id, status: { $ne: 'awaiting_payment' } }) },
    payout: presentPayout(profile),
    addedBy,
    kycEnteredBy: profile?.kycSubmittedBy ? await User.findById(profile.kycSubmittedBy).select('name platformRole').lean().then((u) => (u ? { _id: u._id, name: u.name || null, role: u.platformRole } : null)) : null,
    kycAvailable: !!env.kycKey,
  });
}

/** Master Admin sets this vendor's commission (added on top of their prices) and member discount (share of it). */
async function setVendorPricing(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const { commissionPercent, memberDiscountPercent } = req.valid.body;
  const $set = {};
  if (commissionPercent !== undefined) $set.commissionBps = Math.round(commissionPercent * 100);
  if (memberDiscountPercent !== undefined) $set.memberDiscountBps = Math.round(memberDiscountPercent * 100);
  const before = await VendorProfile.findOne({ user: user._id }).select('commissionBps memberDiscountBps').lean();
  const p = await VendorProfile.findOneAndUpdate({ user: user._id }, { $set }, { upsert: true, returnDocument: 'after' }).lean();
  const pricing = presentRates(p);
  await audit(req, { action: 'vendor.pricing_updated', targetType: 'User', targetId: user._id, summary: `Commission ${pricing.commissionPercent}% · member discount ${pricing.memberDiscountPercent}%`, changes: { before: presentRates(before), after: pricing } });
  notifyUsers([user._id], { type: 'vendor', title: 'Your NIVASA rates were updated', body: `NIVASA commission ${pricing.commissionPercent}% is added to your prices for members; members can get ${pricing.memberDiscountPercent}% of it back as a discount. Your own price stays the same.`, route: 'VendorServices' }).catch(() => {});
  res.json({ pricing });
}

async function decideVendorKyc(req, res) {
  const { decision, note } = req.valid.body;
  if (decision === 'approved') assertOwnerOnly(req, 'approve KYC (it creates the Cashfree payout account)');
  const user = await vendorUser(req.valid.params.id);
  const allowedFrom = decision === 'approved' ? ['pending', 'rejected'] : ['pending', 'approved'];
  const p = await VendorProfile.findOneAndUpdate(
    { user: user._id, kycStatus: { $in: allowedFrom } },
    { $set: { kycStatus: decision, kycNote: note, reviewedBy: req.user._id, reviewedAt: new Date() } },
    { returnDocument: 'after' },
  ).populate([...KYC_DOCS, 'logo']);
  if (!p) throw conflict(decision === 'approved' ? 'Only submitted KYC can be approved.' : 'Only submitted or approved KYC can be rejected.', 'INVALID_TRANSITION');
  await audit(req, { action: `platform.vendor_kyc_${decision}`, targetType: 'User', targetId: user._id, summary: note || p.businessName });
  if (decision === 'approved' && gatewayReady()) ensureVendorPayout(user._id).catch((err) => logger.warn({ err: err.message }, 'Vendor payout account not created'));
  notifyUsers([user._id], { type: 'vendor', title: decision === 'approved' ? 'KYC approved' : 'KYC needs changes', body: decision === 'approved' ? 'You can now list properties and services.' : note, route: 'VendorKyc' }).catch(() => {});
  res.json(presentVendorProfile(p.toObject(), 900));
}

/** Full PAN / Aadhaar / account number, for verification only. Every reveal is audited with the reason. */
async function revealVendorKyc(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const p = await VendorProfile.findOne({ user: user._id }).select('+panEnc +aadhaarEnc +bankAccountEnc').lean();
  if (!p?.panEnc) throw notFound('KYC details');
  await audit(req, { action: 'privacy.kyc_reveal', targetType: 'User', targetId: user._id, summary: req.valid.body.reason });
  res.json({ pan: decryptKyc(p.panEnc), aadhaar: decryptKyc(p.aadhaarEnc), bankAccountNumber: decryptKyc(p.bankAccountEnc), phone: user.phone || null });
}

function adFilter(status, now = new Date()) {
  switch (status) {
    case 'active':
      return { status: 'approved', endsAt: { $gt: now } };
    case 'expired':
      return { status: 'approved', endsAt: { $lte: now } };
    case 'all':
      return {};
    default:
      return { status };
  }
}

async function listAdsPlatform(req, res) {
  const status = AD_FILTERS.includes(req.query.status) ? req.query.status : 'pending';
  const filter = adFilter(status);
  if (AD_KINDS.includes(req.query.kind)) filter.kind = req.query.kind;
  const page = await pagedFind(AdCampaign, filter, req.valid.query, { populate: [{ path: 'vendor', select: 'name' }] });
  const listings = await adListings(page.items);
  res.json({ ...page, items: page.items.map((a) => ({ ...presentAd(a, listings.get(String(a.listing))), vendor: { _id: a.vendor?._id, name: a.vendor?.name || null } })) });
}

async function getAdPlatform(req, res) {
  const ad = await AdCampaign.findById(req.valid.params.id).lean();
  if (!ad) throw notFound('Ad');
  const extra = ad.kind === 'service' ? [{ path: 'category', select: 'name icon' }] : [];
  const listings = await adListings([ad], extra);
  const l = listings.get(String(ad.listing));
  const [vendor, profile] = await Promise.all([User.findById(ad.vendor).select('name phone status').lean(), VendorProfile.findOne({ user: ad.vendor }).select('businessName kycStatus city').lean()]);
  res.json({
    ...presentAd(ad, l),
    listingDetail: l ? { ...l, photos: presentMedia(l.photos), reportCount: undefined } : null,
    vendor: { _id: ad.vendor, name: vendor?.name || null, phone: maskPhone(vendor?.phone), status: vendor?.status, businessName: profile?.businessName || null, kycStatus: profile?.kycStatus || 'not_submitted', city: profile?.city || null },
  });
}

async function decideAd(req, res) {
  const { decision, note } = req.valid.body;
  const ad = await AdCampaign.findOne({ _id: req.valid.params.id, status: 'pending' });
  if (!ad) {
    if (await AdCampaign.exists({ _id: req.valid.params.id })) throw conflict('Only ads waiting for review can be approved or rejected.', 'INVALID_TRANSITION');
    throw notFound('Ad');
  }
  const now = new Date();
  if (decision === 'approved') {
    const l = await LISTING_MODELS[ad.kind].findOne({ _id: ad.listing, moderationStatus: 'approved', ...LISTING_LIVE[ad.kind] }).select('_id').lean();
    if (!l) throw conflict('The listing is no longer approved and live, so this ad cannot run. Reject it instead.', 'LISTING_NOT_LIVE');
    ad.startsAt = now;
    ad.endsAt = new Date(now.getTime() + ad.days * 86_400_000);
  }
  Object.assign(ad, { status: decision, reviewNote: note, reviewedBy: req.user._id, reviewedAt: now });
  await ad.save();
  await audit(req, { action: `platform.ad_${decision}`, targetType: 'AdCampaign', targetId: ad._id, summary: note || `${ad.kind}: ${ad.listingTitle} · ${ad.city} · ${ad.days}d` });
  notifyUsers([ad.vendor], {
    type: 'ad',
    title: decision === 'approved' ? 'Your boost is live' : 'Your boost was not approved',
    body: decision === 'approved' ? `"${ad.listingTitle}" is sponsored in ${ad.city} for ${ad.days} day${ad.days === 1 ? '' : 's'}.` : note,
    route: 'VendorAds',
    id: String(ad._id),
  }).catch(() => {});
  res.json(presentAd(ad.toObject()));
}

// ======================= Gate security: gatemen, visitors (guests), notes =======================
// Society staff (perm "gate") manage gatemen in SocialPanel; gatemen work only in the app (session client "gate");
// members pre-register guests and read notes from the gate. Society context always comes from a verified record:
// the gateman's own staff record or the member's approved membership — never from client input.
const gatemanCreate = z.object({ name: text(120, 2), email, password: z.string().min(10).max(200), phone: phone.optional() }).strict();
const gatemanUpdate = z
  .object({ name: text(120, 2).optional(), phone: phone.nullable().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Send name or phone');
const gatemanStatus = z.object({ status: z.enum(['active', 'disabled']) }).strict();
const gatemanPassword = z.object({ password: z.string().min(10).max(200) }).strict();
const visitorListQuery = pageQuery.extend({ date: date.optional(), status: z.enum([...VISITOR_STATUSES, 'upcoming', 'all']).optional() });
const memberVisitorQuery = pageQuery.extend({ scope: z.enum(['upcoming', 'past']).default('upcoming') });
const memberVisitorCreate = z
  .object({ name: text(80, 2), phone, purpose: optText(120), expectedDate: date, expectedIn: hhmm.optional(), expectedOut: hhmm.optional() })
  .strict()
  .refine((v) => !(v.expectedIn && v.expectedOut) || v.expectedOut > v.expectedIn, { path: ['expectedOut'], message: 'The out time must be after the in time' });
const gateVisitorCreate = z.object({ name: text(80, 2), phone, purpose: optText(120), flatId: objectId, hostId: objectId.optional(), enterNow: z.boolean().default(false) }).strict();
const gateVisitorActionBody = z.object({ note: optText(300), enterNow: z.boolean().optional() }).strict();
const gateFlatQuery = z.object({ q: z.string().trim().max(20).optional() });
const gateNoteCreate = z.object({ memberId: objectId, text: text(500, 3), visitorId: objectId.optional() }).strict();

const VISITOR_STATUS_LABEL = { expected: 'expected', approved: 'approved', rejected: 'rejected', cancelled: 'cancelled', inside: 'inside', exited: 'gone out' };
const VISITOR_GATE_ACTIONS = { expected: ['approve', 'reject'], approved: ['enter', 'reject'], inside: ['exit'] };
const visitorPopulate = [{ path: 'flat', select: 'number floor' }, { path: 'building', select: 'name' }, { path: 'host', select: 'name phone' }];
/** India time HH:MM. */
const indiaTimeNow = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(11, 16);

/** as: 'gate' (actions for the gateman), 'member' (cancel), 'staff' (read only). */
function presentVisitor(v, as) {
  return {
    _id: v._id,
    name: v.name,
    phone: v.phone,
    purpose: v.purpose || null,
    expectedDate: v.expectedDate,
    expectedIn: v.expectedIn || null,
    expectedOut: v.expectedOut || null,
    status: v.status,
    entryAt: v.entryAt || null,
    exitAt: v.exitAt || null,
    approvedAt: v.approvedAt || null,
    rejectedReason: v.rejectedReason || null,
    cancelledAt: v.cancelledAt || null,
    flat: v.flat?._id ? { _id: v.flat._id, number: v.flat.number, floor: v.flat.floor ?? null } : { _id: v.flat },
    building: v.building?._id ? { _id: v.building._id, name: v.building.name } : { _id: v.building },
    host: v.host?._id ? { _id: v.host._id, name: v.host.name || null, ...(as !== 'member' ? { phone: v.host.phone || null } : {}) } : null,
    createdByRole: v.createdByRole,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    actions: as === 'gate' ? VISITOR_GATE_ACTIONS[v.status] || [] : as === 'member' && ['expected', 'approved'].includes(v.status) ? ['cancel'] : [],
  };
}

const presentGateNote = (n, as) => ({
  _id: n._id,
  text: n.text,
  readAt: n.readAt || null,
  createdAt: n.createdAt,
  visitor: n.visitor?._id ? { _id: n.visitor._id, name: n.visitor.name } : null,
  ...(as === 'gate' ? { member: n.member?._id ? { _id: n.member._id, name: n.member.name || null } : { _id: n.member } } : { from: { name: n.gateman?.name || 'Gate security', role: 'gateman' } }),
});

async function pagedVisitors(filter, q, sort) {
  const { page, limit, skip } = paginate(q);
  const [items, total] = await Promise.all([Visitor.find(filter).sort({ ...sort, _id: -1 }).skip(skip).limit(limit).populate(visitorPopulate).lean(), Visitor.countDocuments(filter)]);
  return { items, page, limit, total, pages: Math.ceil(total / limit) };
}

/** Search by guest name, phone digits or flat number (within one society). */
async function visitorSearch(societyId, text) {
  const rx = new RegExp(escapeRegex(text), 'i');
  const digits = text.replace(/\D/g, '');
  const flats = await Flat.find({ society: societyId, number: new RegExp(escapeRegex(text.toUpperCase())) }).select('_id').limit(200).lean();
  return [{ name: rx }, ...(digits.length >= 3 ? [{ phone: new RegExp(digits) }] : []), { flat: { $in: flats.map((f) => f._id) } }];
}

/** Notify the flat's approved members about their guest (type "visitor", app route "Guests"). */
function notifyFlatOfVisitor(v, kind) {
  const titles = { walkin: 'Guest at the gate', walkin_inside: 'Guest entered', approved: 'Guest approved', inside: 'Guest entered', rejected: 'Guest not allowed in' };
  const bodies = {
    walkin: `${v.name} is at the gate for your flat${v.purpose ? ` (${v.purpose})` : ''}. Gate security let them in when you're ready.`,
    walkin_inside: `${v.name} came to the gate for your flat${v.purpose ? ` (${v.purpose})` : ''} and was let in by gate security.`,
    approved: `${v.name} has been approved by gate security.`,
    inside: `${v.name} has entered the society.`,
    rejected: `${v.name} was not allowed in${v.rejectedReason ? `: ${v.rejectedReason}` : '.'}`,
  };
  notifyFlatResidents(v.society, v.flat?._id || v.flat, { type: 'visitor', title: titles[kind], body: bodies[kind], route: 'Guests', id: v._id }).catch(() => {});
}

/** Gate guard: a gate session of an ACTIVE gateman record of an ACTIVE society (context from that record only). */
async function requireGateman(req, _res, next) {
  if (req.client !== 'gate') throw forbidden('This is for gate staff. Use "Gate staff sign-in" in the app.', 'NOT_GATEMAN');
  const staff = await SocietyStaff.findOne({ user: req.user._id, role: 'gateman', status: 'active' }).lean();
  if (!staff) throw forbidden('This gate account has been disabled by the society.', 'NOT_GATEMAN');
  const society = await Society.findById(staff.society).populate('logo').lean();
  if (!society || society.status !== 'active') throw forbidden('This society is currently suspended.', 'SOCIETY_SUSPENDED');
  req.staff = staff;
  req.society = society;
  req.societyId = society._id;
  req.actorRole = 'society_gateman';
  next();
}

// ---------- society staff: gatemen + visitor log ----------
const presentGateman = (s) => ({
  _id: s._id,
  userId: s.user?._id || s.user,
  name: s.user?.name || null,
  email: s.user?.email || null,
  phone: s.phone || null,
  status: s.status,
  lastLoginAt: s.user?.lastLoginAt || null,
  createdAt: s.createdAt,
});

async function listGatemen(req, res) {
  const staff = await SocietyStaff.find({ society: req.societyId, role: 'gateman' }).populate('user', 'name email status lastLoginAt').sort({ createdAt: 1 }).lean();
  res.json({ items: staff.map(presentGateman) });
}

async function createGateman(req, res) {
  const { name, email: mail, password, phone: mobile } = req.valid.body;
  validatePasswordStrength(password);
  const taken = () => conflict('This email is already used by another account. Use a different email for the gateman.', 'EMAIL_TAKEN');
  if (await User.exists({ email: mail })) throw taken();
  const passwordHash = await hashPassword(password);
  let created;
  try {
    created = await mongoose.connection.transaction(async (session) => {
      const [user] = await User.create([{ name, email: mail, passwordHash, status: 'active' }], { session });
      const [staff] = await SocietyStaff.create([{ society: req.societyId, user: user._id, role: 'gateman', phone: mobile || undefined, addedBy: req.user._id }], { session });
      return { user, staff };
    });
  } catch (err) {
    if (err?.code === 11000) throw taken();
    throw err;
  }
  await audit(req, { action: 'gate.gateman_created', targetType: 'SocietyStaff', targetId: created.staff._id, summary: `${name} <${mail}>` });
  res.status(201).json(presentGateman({ ...created.staff.toObject(), user: created.user.toObject() }));
}

async function ownGateman(req) {
  const staff = await SocietyStaff.findOne({ _id: req.valid.params.id, society: req.societyId, role: 'gateman' });
  if (!staff) throw notFound('Gateman');
  return staff;
}

async function updateGateman(req, res) {
  const staff = await ownGateman(req);
  const { name, phone: mobile } = req.valid.body;
  if (name !== undefined) await User.updateOne({ _id: staff.user }, { name });
  if (mobile !== undefined) staff.phone = mobile || undefined;
  await staff.save();
  await audit(req, { action: 'gate.gateman_updated', targetType: 'SocietyStaff', targetId: staff._id, changes: req.valid.body });
  res.json(presentGateman(await SocietyStaff.findById(staff._id).populate('user', 'name email status lastLoginAt').lean()));
}

/** Disable signs the gateman out everywhere at once (the account is disabled too); enable restores both. */
async function setGatemanStatus(req, res) {
  const staff = await ownGateman(req);
  const { status } = req.valid.body;
  if (staff.status !== status) {
    staff.status = status;
    await staff.save();
    await User.updateOne({ _id: staff.user }, { status });
    if (status === 'disabled') await revokeAllSessions(staff.user, 'gateman_disabled');
    await audit(req, { action: status === 'disabled' ? 'gate.gateman_disabled' : 'gate.gateman_enabled', targetType: 'SocietyStaff', targetId: staff._id });
  }
  res.json(presentGateman(await SocietyStaff.findById(staff._id).populate('user', 'name email status lastLoginAt').lean()));
}

async function setGatemanPassword(req, res) {
  const staff = await ownGateman(req);
  validatePasswordStrength(req.valid.body.password);
  await User.updateOne({ _id: staff.user }, { passwordHash: await hashPassword(req.valid.body.password), passwordChangedAt: new Date(), failedLoginCount: 0, $unset: { lockedUntil: 1 } });
  await revokeAllSessions(staff.user, 'password_set_by_society');
  await audit(req, { action: 'gate.gateman_password_set', targetType: 'SocietyStaff', targetId: staff._id });
  res.json({ ok: true });
}

/** Read-only visitor log for society staff. */
async function societyVisitors(req, res) {
  const q = req.valid.query;
  const filter = { society: req.societyId };
  if (q.date) filter.expectedDate = q.date;
  if (q.status === 'upcoming') {
    filter.expectedDate = { $gte: q.date || indiaToday() };
    filter.status = { $in: ['expected', 'approved'] };
  } else if (q.status && q.status !== 'all') filter.status = q.status;
  if (q.q) filter.$or = await visitorSearch(req.societyId, q.q);
  const page = await pagedVisitors(filter, q, { expectedDate: -1, createdAt: -1 });
  res.json({ ...page, items: page.items.map((v) => presentVisitor(v, 'staff')) });
}

// ---------- gateman (app) ----------
async function gateMe(req, res) {
  const today = indiaToday();
  const counts = await Visitor.aggregate([{ $match: { society: req.societyId, $or: [{ expectedDate: today }, { status: 'inside' }] } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  res.json({ user: { _id: req.user._id, name: req.user.name, email: req.user.email }, gate: gatePayload(req.society, req.staff), today: { date: today, ...Object.fromEntries(counts.map((c) => [c._id, c.n])) } });
}

async function gateVisitors(req, res) {
  const q = req.valid.query;
  const today = indiaToday();
  const filter = { society: req.societyId };
  let sort = { expectedDate: 1, expectedIn: 1, createdAt: -1 };
  if (q.status === 'upcoming') {
    filter.expectedDate = { $gte: q.date || today };
    filter.status = { $in: ['expected', 'approved'] };
  } else if (q.status === 'inside') {
    // Guests still inside, whatever day they were expected.
    filter.status = 'inside';
    if (q.date) filter.expectedDate = q.date;
    sort = { entryAt: -1 };
  } else {
    filter.expectedDate = q.date || today;
    if (q.status && q.status !== 'all') filter.status = q.status;
  }
  if (q.q) filter.$or = await visitorSearch(req.societyId, q.q);
  const page = await pagedVisitors(filter, q, sort);
  res.json({ ...page, date: q.status === 'inside' && !q.date ? null : q.date || today, items: page.items.map((v) => presentVisitor(v, 'gate')) });
}

async function gateVisitor(req, res) {
  const v = await Visitor.findOne({ _id: req.valid.params.id, society: req.societyId }).populate(visitorPopulate).lean();
  if (!v) throw notFound('Guest');
  res.json(presentVisitor(v, 'gate'));
}

/** Walk-in guest added at the gate for a flat (and optionally one of its members): approved, or inside with enterNow. */
async function gateAddVisitor(req, res) {
  const { name, phone: mobile, purpose, flatId, hostId, enterNow } = req.valid.body;
  const flat = await Flat.findOne({ _id: flatId, society: req.societyId, active: true }).select('building number').lean();
  if (!flat) throw badRequest('Choose a flat of this society');
  let host;
  if (hostId) {
    const m = await SocietyMembership.findOne({ society: req.societyId, flat: flat._id, user: hostId, status: 'approved' }).select('user').lean();
    if (!m) throw badRequest('Choose a member who lives in this flat');
    host = m.user;
  }
  const now = new Date();
  const v = await Visitor.create({
    society: req.societyId,
    flat: flat._id,
    building: flat.building,
    host,
    name,
    phone: mobile,
    purpose,
    expectedDate: indiaToday(),
    expectedIn: indiaTimeNow(),
    status: enterNow ? 'inside' : 'approved',
    approvedBy: req.user._id,
    approvedAt: now,
    ...(enterNow ? { entryAt: now, enteredBy: req.user._id } : {}),
    createdBy: req.user._id,
    createdByRole: 'gateman',
  });
  await audit(req, { action: 'gate.visitor_walkin', targetType: 'Visitor', targetId: v._id, summary: `${name} → flat ${flat.number}${enterNow ? ' (entered)' : ''}` });
  notifyFlatOfVisitor(v, enterNow ? 'walkin_inside' : 'walkin');
  const full = await Visitor.findById(v._id).populate(visitorPopulate).lean();
  res.status(201).json(presentVisitor(full, 'gate'));
}

const GATE_VISITOR_ACTIONS = {
  approve: { from: ['expected'], to: 'approved' },
  reject: { from: ['expected', 'approved'], to: 'rejected' },
  enter: { from: ['approved'], to: 'inside' },
  exit: { from: ['inside'], to: 'exited' },
};

/** approve | reject | enter | exit — the status guard in the update makes double taps and two gates safe. */
async function gateVisitorAction(req, res) {
  const action = req.params.action;
  const def = GATE_VISITOR_ACTIONS[action];
  if (!def) throw notFound('Action');
  const { note, enterNow } = req.valid.body;
  const now = new Date();
  const $set = { status: def.to };
  if (action === 'approve') {
    Object.assign($set, { approvedBy: req.user._id, approvedAt: now });
    if (enterNow) Object.assign($set, { status: 'inside', entryAt: now, enteredBy: req.user._id });
  }
  if (action === 'reject' && note) $set.rejectedReason = note;
  if (action === 'enter') Object.assign($set, { entryAt: now, enteredBy: req.user._id });
  if (action === 'exit') Object.assign($set, { exitAt: now, exitedBy: req.user._id });
  const v = await Visitor.findOneAndUpdate({ _id: req.valid.params.id, society: req.societyId, status: { $in: def.from } }, { $set }, { returnDocument: 'after' }).populate(visitorPopulate).lean();
  if (!v) {
    const cur = await Visitor.findOne({ _id: req.valid.params.id, society: req.societyId }).select('status').lean();
    if (!cur) throw notFound('Guest');
    throw conflict(`This guest is already ${VISITOR_STATUS_LABEL[cur.status]}.`, 'INVALID_TRANSITION');
  }
  await audit(req, { action: `gate.visitor_${{ approve: 'approved', reject: 'rejected', enter: 'entered', exit: 'exited' }[action]}`, targetType: 'Visitor', targetId: v._id, summary: `${v.name} · flat ${v.flat?.number || ''}${note ? ` · ${note}` : ''}` });
  if (v.status === 'approved') notifyFlatOfVisitor(v, 'approved');
  else if (v.status === 'inside') notifyFlatOfVisitor(v, 'inside');
  else if (v.status === 'rejected') notifyFlatOfVisitor(v, 'rejected');
  res.json(presentVisitor(v, 'gate'));
}

const presentGateMember = (m) => ({
  _id: m.user._id,
  membershipId: m._id,
  name: m.user.name || null,
  phone: m.user.phone || null,
  flat: m.flat?._id ? { _id: m.flat._id, number: m.flat.number, floor: m.flat.floor ?? null } : null,
  building: m.building?._id ? { _id: m.building._id, name: m.building.name } : null,
  residentType: m.residentType,
});
const gateMemberPopulate = [{ path: 'user', select: 'name phone accountType' }, { path: 'flat', select: 'number floor' }, { path: 'building', select: 'name' }];

/** Approved members of THIS society with full phone numbers (so the gate can call). No vendors, no other society. */
async function gateMembers(req, res) {
  const q = req.valid.query;
  const filter = { society: req.societyId, status: 'approved' };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const digits = q.q.replace(/\D/g, '');
    const [users, flats] = await Promise.all([
      User.find({ accountType: { $ne: 'vendor' }, $or: [{ name: rx }, ...(digits.length >= 3 ? [{ phone: new RegExp(digits) }] : [])] }).select('_id').limit(500).lean(),
      Flat.find({ society: req.societyId, number: new RegExp(escapeRegex(q.q.toUpperCase())) }).select('_id').limit(200).lean(),
    ]);
    filter.$or = [{ user: { $in: users.map((u) => u._id) } }, { flat: { $in: flats.map((f) => f._id) } }];
  }
  const page = await pagedFind(SocietyMembership, filter, { ...q, sort: undefined }, { populate: gateMemberPopulate });
  res.json({ ...page, items: page.items.filter((m) => m.user && m.user.accountType !== 'vendor').map(presentGateMember) });
}

async function gateMember(req, res) {
  const memberships = await SocietyMembership.find({ society: req.societyId, user: req.valid.params.id, status: 'approved' }).populate(gateMemberPopulate).lean();
  const live = memberships.filter((m) => m.user && m.user.accountType !== 'vendor');
  if (!live.length) throw notFound('Member');
  const flats = live.map((m) => m.flat?._id).filter(Boolean);
  const [visitors, notes] = await Promise.all([
    Visitor.find({ society: req.societyId, flat: { $in: flats } }).sort({ createdAt: -1 }).limit(20).populate(visitorPopulate).lean(),
    GateNote.find({ society: req.societyId, member: live[0].user._id }).sort({ createdAt: -1 }).limit(10).populate('visitor', 'name').populate('member', 'name').lean(),
  ]);
  const u = live[0].user;
  res.json({
    member: { _id: u._id, name: u.name || null, phone: u.phone || null },
    flats: live.map((m) => ({ membershipId: m._id, flat: presentGateMember(m).flat, building: presentGateMember(m).building, residentType: m.residentType })),
    recentVisitors: visitors.map((v) => presentVisitor(v, 'gate')),
    notes: notes.map((n) => presentGateNote(n, 'gate')),
  });
}

/** Flats for the walk-in form: number, building and the approved members (to pick a host). */
async function gateFlats(req, res) {
  const filter = { society: req.societyId, active: true };
  if (req.valid.query.q) filter.number = new RegExp(escapeRegex(req.valid.query.q.toUpperCase()));
  const flats = await Flat.find(filter).sort({ number: 1 }).limit(20).populate('building', 'name').lean();
  const ms = await SocietyMembership.find({ society: req.societyId, flat: { $in: flats.map((f) => f._id) }, status: 'approved' }).populate('user', 'name phone accountType').lean();
  const byFlat = {};
  for (const m of ms) if (m.user && m.user.accountType !== 'vendor') (byFlat[String(m.flat)] ||= []).push({ _id: m.user._id, name: m.user.name || null, phone: m.user.phone || null, residentType: m.residentType });
  res.json({ items: flats.map((f) => ({ _id: f._id, number: f.number, floor: f.floor ?? null, building: f.building?._id ? { _id: f.building._id, name: f.building.name } : null, members: byFlat[String(f._id)] || [] })) });
}

async function gateSendNote(req, res) {
  const { memberId, text: body, visitorId } = req.valid.body;
  const m = await SocietyMembership.findOne({ society: req.societyId, user: memberId, status: 'approved' }).select('user').lean();
  if (!m) throw badRequest('Choose a member of this society');
  let visitor = null;
  if (visitorId) {
    visitor = await Visitor.findOne({ _id: visitorId, society: req.societyId }).select('name').lean();
    if (!visitor) throw badRequest('Unknown guest');
  }
  const note = await GateNote.create({ society: req.societyId, gateman: req.user._id, member: m.user, visitor: visitor?._id, text: body });
  await audit(req, { action: 'gate.note_sent', targetType: 'GateNote', targetId: note._id, summary: body.slice(0, 120) });
  notifyUsers([m.user], { society: req.societyId, type: 'visitor', title: 'Note from the gate', body: body.slice(0, 300), route: 'Guests', id: note._id }).catch(() => {});
  const full = await GateNote.findById(note._id).populate('member', 'name').populate('visitor', 'name').lean();
  res.status(201).json(presentGateNote(full, 'gate'));
}

async function gateNotes(req, res) {
  const page = await pagedFind(GateNote, { society: req.societyId, gateman: req.user._id }, req.valid.query, { populate: [{ path: 'member', select: 'name' }, { path: 'visitor', select: 'name' }] });
  res.json({ ...page, items: page.items.map((n) => presentGateNote(n, 'gate')) });
}

// ---------- member (app, approved membership) ----------
/** Upcoming = still to come today or later, or inside now; past = everything else. Only the member's own flat. */
function memberVisitorScope(scope, today) {
  const upcoming = [{ status: 'inside' }, { expectedDate: { $gte: today }, status: { $in: ['expected', 'approved'] } }];
  return scope === 'upcoming' ? { $or: upcoming } : { $nor: upcoming };
}

async function memberVisitors(req, res) {
  const q = req.valid.query;
  const filter = { society: req.societyId, flat: req.membership.flat, ...memberVisitorScope(q.scope, indiaToday()) };
  const sort = q.scope === 'upcoming' ? { expectedDate: 1, expectedIn: 1, createdAt: -1 } : { expectedDate: -1, createdAt: -1 };
  const [page, unreadNotes] = await Promise.all([pagedVisitors(filter, q, sort), GateNote.countDocuments({ society: req.societyId, member: req.user._id, readAt: null })]);
  res.json({ ...page, scope: q.scope, unreadNotes, items: page.items.map((v) => presentVisitor(v, 'member')) });
}

async function memberAddVisitor(req, res) {
  const b = req.valid.body;
  if (b.expectedDate < indiaToday() || b.expectedDate > indiaToday(30)) throw badRequest('Choose a date from today up to 30 days ahead');
  const flat = await Flat.findOne({ _id: req.membership.flat, society: req.societyId }).select('building').lean();
  if (!flat) throw notFound('Flat');
  const v = await Visitor.create({ society: req.societyId, flat: flat._id, building: flat.building, host: req.user._id, ...b, status: 'expected', createdBy: req.user._id, createdByRole: 'member' });
  const full = await Visitor.findById(v._id).populate(visitorPopulate).lean();
  res.status(201).json(presentVisitor(full, 'member'));
}

async function memberCancelVisitor(req, res) {
  const v = await Visitor.findOneAndUpdate(
    { _id: req.valid.params.id, society: req.societyId, flat: req.membership.flat, status: { $in: ['expected', 'approved'] } },
    { $set: { status: 'cancelled', cancelledAt: new Date() } },
    { returnDocument: 'after' },
  ).populate(visitorPopulate).lean();
  if (!v) {
    const cur = await Visitor.findOne({ _id: req.valid.params.id, society: req.societyId, flat: req.membership.flat }).select('status').lean();
    if (!cur) throw notFound('Guest');
    throw conflict(`This guest is already ${VISITOR_STATUS_LABEL[cur.status]} and can't be cancelled.`, 'INVALID_TRANSITION');
  }
  res.json(presentVisitor(v, 'member'));
}

async function memberGateNotes(req, res) {
  const filter = { society: req.societyId, member: req.user._id };
  const [page, unread] = await Promise.all([
    pagedFind(GateNote, filter, req.valid.query, { populate: [{ path: 'gateman', select: 'name' }, { path: 'visitor', select: 'name' }] }),
    GateNote.countDocuments({ ...filter, readAt: null }),
  ]);
  res.json({ ...page, unread, items: page.items.map((n) => presentGateNote(n, 'member')) });
}

async function markGateNoteRead(req, res) {
  const filter = { _id: req.valid.params.id, society: req.societyId, member: req.user._id };
  await GateNote.updateOne({ ...filter, readAt: null }, { readAt: new Date() });
  const n = await GateNote.findOne(filter).select('readAt').lean();
  if (!n) throw notFound('Note');
  res.json({ ok: true, readAt: n.readAt });
}

/** Gateman routes (app, session client "gate"). */
const gateRouter = Router();
const gateId = validate({ params: idParam });
gateRouter.use(authenticateAny, requireGateman);
gateRouter.get('/me', gateMe);
gateRouter.get('/visitors', validate({ query: visitorListQuery }), gateVisitors);
gateRouter.post('/visitors', validate({ body: gateVisitorCreate }), gateAddVisitor);
gateRouter.get('/visitors/:id', gateId, gateVisitor);
gateRouter.post('/visitors/:id/:action', gateId, validate({ body: gateVisitorActionBody }), gateVisitorAction);
gateRouter.get('/members', validate({ query: pageQuery }), gateMembers);
gateRouter.get('/members/:id', gateId, gateMember);
gateRouter.get('/flats', validate({ query: gateFlatQuery }), gateFlats);
gateRouter.post('/notes', validate({ body: gateNoteCreate }), gateSendNote);
gateRouter.get('/notes', validate({ query: pageQuery }), gateNotes);

const id$1 = validate({ params: idParam });
const page$1 = validate({ query: pageQuery });

/** Resident features that require an APPROVED society membership. */
const residentRouter = Router();
residentRouter.use(authenticate, requireMembership);

residentRouter.get('/home', home);

residentRouter.get('/complaint-categories', complaintCategories);
residentRouter.get('/complaints', page$1, myComplaints);
residentRouter.post('/complaints', validate({ body: complaintCreate }), createComplaint);
residentRouter.get('/complaints/:id', id$1, getComplaint);
residentRouter.post('/complaints/:id/comments', id$1, validate({ body: complaintComment }), commentOnComplaint);
residentRouter.post('/complaints/:id/action', id$1, validate({ body: complaintResidentAction }), residentComplaintAction);

residentRouter.get('/announcements', page$1, listAnnouncements);
residentRouter.get('/announcements/:id', id$1, getAnnouncement);

residentRouter.get('/posts', page$1, feed);
residentRouter.post('/posts', validate({ body: postCreate }), createPost);
residentRouter.get('/posts/:id', id$1, getPost);
residentRouter.delete('/posts/:id', id$1, deleteOwnPost);
residentRouter.post('/posts/:id/like', id$1, toggleLike);
residentRouter.post('/posts/:id/comments', id$1, validate({ body: commentCreate }), addComment);
residentRouter.post('/posts/:id/report', id$1, validate({ body: reportCreate }), reportPostOrComment('post'));
residentRouter.post('/comments/:id/report', id$1, validate({ body: reportCreate }), reportPostOrComment('comment'));

residentRouter.get('/polls', listPolls);
residentRouter.get('/polls/:id', id$1, getPollResident);
residentRouter.post('/polls/:id/vote', id$1, validate({ body: pollVote }), votePoll);

residentRouter.get('/service-categories', serviceCategories);
residentRouter.get('/service-requests', page$1, myServiceRequests);
residentRouter.post('/service-requests', validate({ body: serviceRequestCreate }), createServiceRequest);
residentRouter.post('/service-requests/:id/cancel', id$1, cancelServiceRequest);

residentRouter.get('/facilities', listFacilities);
residentRouter.get('/facilities/:id/availability', id$1, facilityAvailability);
residentRouter.get('/bookings', page$1, myBookings);
residentRouter.post('/bookings', validate({ body: bookingCreate }), bookFacility);
residentRouter.post('/bookings/:id/cancel', id$1, cancelBooking);

residentRouter.get('/invoices', page$1, myInvoices);
residentRouter.get('/invoices/:id', id$1, getInvoice);
residentRouter.post('/invoices/:id/pay', id$1, startPayment);
residentRouter.post('/payments/confirm', validate({ body: paymentConfirm }), confirmPayment);
residentRouter.get('/payments', page$1, myPayments);
residentRouter.get('/payments/:id', id$1, paymentStatus);
residentRouter.get('/receipts/:id', id$1, getReceipt);
residentRouter.get('/receipts/:id/pdf', id$1, receiptPdf);

// Gate security: the member's guests (own flat only) and notes from the gate.
residentRouter.get('/visitors', validate({ query: memberVisitorQuery }), memberVisitors);
residentRouter.post('/visitors', validate({ body: memberVisitorCreate }), memberAddVisitor);
residentRouter.post('/visitors/:id/cancel', id$1, memberCancelVisitor);
residentRouter.get('/gate-notes', page$1, memberGateNotes);
residentRouter.post('/gate-notes/:id/read', id$1, markGateNoteRead);

/** Marketplace & property: any signed-in (phone-verified) user; no society membership required. */
const listingsRouter = Router();
listingsRouter.use(['/properties', '/marketplace', '/service-offers', '/service-bookings'], authenticate);

listingsRouter.get('/properties', validate({ query: propertyQuery }), browseProperties);
listingsRouter.get('/properties/mine', page$1, myProperties);
listingsRouter.post('/properties', validate({ body: propertyCreate }), createProperty);
listingsRouter.get('/properties/:id', id$1, getProperty);
listingsRouter.patch('/properties/:id', id$1, validate({ body: propertyUpdate }), updateProperty);
listingsRouter.delete('/properties/:id', id$1, deleteProperty);
listingsRouter.post('/properties/:id/report', id$1, validate({ body: reportCreate }), reportListing('property'));

listingsRouter.get('/marketplace/categories', marketplaceCategories);
listingsRouter.get('/marketplace', validate({ query: marketplaceQuery }), browseMarketplace);
listingsRouter.get('/marketplace/mine', page$1, myMarketplace);
listingsRouter.post('/marketplace', validate({ body: marketplaceCreate }), createMarketplaceItem);
listingsRouter.get('/marketplace/:id', id$1, getMarketplaceItem);
listingsRouter.patch('/marketplace/:id', id$1, validate({ body: marketplaceUpdate }), updateMarketplaceItem);
listingsRouter.delete('/marketplace/:id', id$1, deleteMarketplaceItem);
listingsRouter.post('/marketplace/:id/report', id$1, validate({ body: reportCreate }), reportListing('marketplace'));

listingsRouter.get('/service-offers/categories', offerCategories);
listingsRouter.get('/service-offers', validate({ query: offerQuery }), browseOffers);
listingsRouter.get('/service-offers/mine', page$1, myOffers);
listingsRouter.post('/service-offers', validate({ body: offerCreate }), createOffer);
listingsRouter.get('/service-offers/:id', id$1, getOffer);
listingsRouter.patch('/service-offers/:id', id$1, validate({ body: offerUpdate }), updateOffer);
listingsRouter.delete('/service-offers/:id', id$1, deleteOffer);
listingsRouter.post('/service-offers/:id/report', id$1, validate({ body: reportCreate }), reportListing('service'));
listingsRouter.post('/service-offers/:id/bookings', id$1, validate({ body: serviceBookingCreate }), bookService);

// A member's own bookings of vendor services.
listingsRouter.get('/service-bookings', validate({ query: bookingStatusQuery }), myServiceBookings);
listingsRouter.post('/service-bookings/:id/cancel', id$1, validate({ body: bookingNote }), cancelMyServiceBooking);

/** Vendor accounts: KYC, dashboard, bookings of their services, boosted ads. No society context, ever. */
const vendorRouter = Router();
vendorRouter.use(authenticate, requireVendor);
vendorRouter.get('/profile', getVendorProfile);
vendorRouter.put('/shop', validate({ body: shopUpdate }), updateShop);
vendorRouter.put('/kyc', validate({ body: kycSubmit }), submitKyc);
vendorRouter.get('/dashboard', vendorDashboard);
vendorRouter.get('/earnings', page$1, vendorEarnings);
vendorRouter.get('/bookings', validate({ query: bookingStatusQuery }), vendorBookings);
vendorRouter.get('/bookings/:id', id$1, vendorBooking);
vendorRouter.post('/bookings/:id/mark-paid', id$1, validate({ body: bookingMarkPaid }), markBookingPaid);
vendorRouter.post('/bookings/:id/:action', id$1, validate({ body: bookingNote }), vendorBookingAction);
vendorRouter.get('/ads', page$1, myAds);
vendorRouter.post('/ads', validate({ body: adCreate }), createAd);
vendorRouter.post('/ads/:id/cancel', id$1, cancelAd);


// ======================= Online payments: Cashfree checkout (skills/cashfree-payments) =======================
/**
 * One generic checkout for every kind of payment. The amount is always computed by the server; "paid" is decided only
 * from Cashfree's API (GET order = PAID + a SUCCESS payment), never from the redirect or the webhook payload alone.
 */


const gatewayReady = () => providerConfigured() && provider.name === 'cashfree';
function assertGatewayReady() {
  if (!gatewayReady()) throw unavailable('Online payment is not available yet. Please pay in cash or at the office.', 'PAYMENTS_UNAVAILABLE');
}
const newGatewayOrderId = (kind) => `${GATEWAY_PREFIX[kind]}_${new mongoose.Types.ObjectId().toHexString()}`;
const checkoutToken = (orderId) => hmac(env.JWT_ACCESS_SECRET, `checkout:${orderId}`).slice(0, 32);
const apiBase = () => env.PUBLIC_API_BASE_URL.replace(/\/$/, '');
const APP_RETURN_URL = 'addaapp://payment-result';

function presentCheckout(go) {
  return {
    orderId: go.orderId,
    kind: go.kind,
    ref: go.ref,
    amountPaise: go.amountPaise,
    status: go.status,
    mode: env.paymentMode,
    paidAt: go.paidAt || null,
    lastError: go.lastError || null,
    checkoutUrl: go.status === 'created' ? `${apiBase()}/api/v1/pay/checkout/${go.orderId}?t=${checkoutToken(go.orderId)}` : null,
    returnUrl: APP_RETURN_URL,
  };
}

/** Society money (dues, facility fees) goes to the society's Cashfree vendor account when one is set. */
const societySplits = (society, amountPaise) =>
  society?.payments?.settlementMode === 'cashfree_split' && society.payments.linkedAccountId ? [{ vendorId: society.payments.linkedAccountId, amountPaise }] : [];

/** Creates (or reuses an open) Cashfree order for one thing to pay. */
async function startGatewayCheckout({ kind, ref, society, user, amountPaise, splits = [], note, orderId, reuse = true }) {
  assertGatewayReady();
  if (!Number.isInteger(amountPaise) || amountPaise < 100) throw badRequest('Online payment needs an amount of at least ₹1.');
  if (reuse) {
    const open = await GatewayOrder.findOne({ kind, ref, user: user._id, status: 'created', amountPaise, expiresAt: { $gt: new Date(Date.now() + 5 * 60000) } }).sort({ createdAt: -1 });
    if (open) return open;
  }
  if (!/^[6-9]\d{9}$/.test(user.phone || '')) throw badRequest('Add your mobile number to your profile to pay online.', 'PHONE_REQUIRED');
  const id = orderId || newGatewayOrderId(kind);
  const expiresAt = new Date(Date.now() + CHECKOUT_MINUTES * 60000);
  const o = await provider.createOrder({
    orderId: id,
    amountPaise,
    customer: { id: `u${user._id}`, phone: user.phone, name: user.name, email: user.email },
    note,
    tags: { kind, ref: String(ref) },
    splits,
    returnUrl: `${apiBase()}/api/v1/pay/return?order_id=${id}`,
    notifyUrl: `${apiBase()}/api/v1/payments/webhook/cashfree`,
    expiresAt,
  });
  if (o.amount !== amountPaise) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Gateway order amount mismatch');
  return GatewayOrder.create({ orderId: id, mode: env.paymentMode, kind, ref, society, user: user._id, amountPaise, splits, sessionId: o.sessionId, status: 'created', expiresAt });
}

/** Ask Cashfree for the order's state and apply it. Safe to call any number of times (redirect, webhook, app, job). */
async function syncGatewayOrder(orderId, source = 'sync') {
  const go = await GatewayOrder.findOne({ orderId });
  if (!go) return null;
  if (go.status !== 'created' || !gatewayReady()) return go;
  const o = await provider.getOrder(orderId);
  if (o.order_status === 'PAID') {
    const pays = await provider.getOrderPayments(orderId);
    const ok = (Array.isArray(pays) ? pays : []).find((p) => p.payment_status === 'SUCCESS');
    if (!ok) return go;
    const amountPaise = toPaise(ok.payment_amount);
    const info = { providerPaymentId: String(ok.cf_payment_id), method: ok.payment_group, amountPaise, source };
    if (amountPaise !== go.amountPaise) {
      logger.error({ orderId, paid: amountPaise, expected: go.amountPaise }, 'Cashfree amount mismatch — not applied');
      return GatewayOrder.findOneAndUpdate({ _id: go._id, status: 'created' }, { status: 'amount_mismatch', providerPaymentId: info.providerPaymentId, lastError: `Paid ${amountPaise} paise, expected ${go.amountPaise}` }, { returnDocument: 'after' });
    }
    const outcome = await settleGatewayOrder(go, info);
    const done = await GatewayOrder.findOneAndUpdate({ _id: go._id, status: 'created' }, { status: 'paid', providerPaymentId: info.providerPaymentId, method: info.method, paidAt: new Date(), lastError: null }, { returnDocument: 'after' });
    if (done && outcome === 'duplicate') {
      // Already paid through another checkout: give this second payment back in full.
      await refundGatewayOrder(done, done.amountPaise, 'Duplicate payment', 'duplicate').catch((err) => logger.error({ orderId, err: err.message }, 'Duplicate payment refund failed'));
    }
    return done || GatewayOrder.findById(go._id);
  }
  if (['EXPIRED', 'TERMINATED'].includes(o.order_status)) {
    const exp = await GatewayOrder.findOneAndUpdate({ _id: go._id, status: 'created' }, { status: 'expired' }, { returnDocument: 'after' });
    if (exp && exp.kind === 'order') await expireOrderCheckout(exp.ref);
    return exp || GatewayOrder.findById(go._id);
  }
  const pays = await provider.getOrderPayments(orderId).catch(() => []);
  const last = Array.isArray(pays) && pays.length ? pays[pays.length - 1] : null;
  if (last && ['FAILED', 'USER_DROPPED', 'CANCELLED', 'VOID'].includes(last.payment_status)) {
    go.lastError = (last.payment_message || (last.payment_status === 'USER_DROPPED' ? 'Payment was not completed' : 'Payment failed')).slice(0, 300);
    await GatewayOrder.updateOne({ _id: go._id, status: 'created' }, { lastError: go.lastError });
  }
  return go;
}

/** Apply a confirmed payment to what was paid for. Returns 'applied' or 'duplicate' (already paid another way). */
async function settleGatewayOrder(go, info) {
  if (go.kind === 'invoice') {
    const p = await Payment.findOne({ providerOrderId: go.orderId }).select('_id').lean();
    if (!p) return 'applied';
    await markCaptured(p._id, { providerPaymentId: info.providerPaymentId, providerMethod: info.method, source: info.source, amountPaise: info.amountPaise });
    return 'applied';
  }
  if (go.kind === 'facility') return facilityPaidOnline(go, info);
  if (go.kind === 'booking') return bookingPaidOnline(go, info);
  return orderPaidOnline(go, info);
}

async function facilityPaidOnline(go, info) {
  const now = new Date();
  const b = await FacilityBooking.findOneAndUpdate(
    { _id: go.ref, 'payment.status': { $nin: ['paid', 'refund_pending', 'refunded'] } },
    { $set: { 'payment.status': 'paid', 'payment.amountPaise': info.amountPaise, 'payment.providerOrderId': go.orderId, 'payment.paidAt': now } },
    { returnDocument: 'after' },
  ).populate('facility', 'name');
  if (!b) return 'duplicate';
  await postLedgerEntry({ society: b.society, direction: 'credit', amountPaise: info.amountPaise, account: 'gateway', category: 'Facility booking', entryType: 'other_income', sourceType: 'payment', sourceId: go._id, memo: `Online fee ${b.facility?.name || ''} ${b.date} · ${info.providerPaymentId}`.trim(), eventKey: `gateway:${go.orderId}:capture` });
  notifyUsers([b.user], { society: b.society, type: 'payment', title: 'Booking fee paid', body: `${formatINR(info.amountPaise)} paid for ${b.facility?.name || 'your booking'} on ${b.date}.`, route: 'Bookings' }).catch(() => {});
  if (b.status !== 'confirmed') {
    // Cancelled/declined while the member was paying: refund straight away.
    await FacilityBooking.updateOne({ _id: b._id }, { 'payment.status': 'refund_pending' });
    const fresh = await GatewayOrder.findById(go._id);
    await refundGatewayOrder(fresh, info.amountPaise, 'Booking no longer active', 'cancel', { force: true }).catch((err) => logger.error({ err: err.message }, 'Facility refund failed'));
  }
  return 'applied';
}

/** Service booking paid online: the same settlement numbers as a cash "mark paid". */
async function bookingPaidOnline(go, info) {
  const cur = await ServiceBooking.findById(go.ref).lean();
  if (!cur) return 'applied';
  const now = new Date();
  const s = serviceOnlineSettlement(cur, info.amountPaise);
  const share = await subAdminShareFor(cur.vendor, s.netToPlatformPaise);
  const b = await ServiceBooking.findOneAndUpdate(
    { _id: go.ref, 'payment.status': { $ne: 'paid' } },
    {
      $set: { payment: { status: 'paid', method: 'online', providerOrderId: go.orderId, amountPaise: info.amountPaise, paidAt: now, markedBy: go.user, ...s, ...share } },
      $push: { timeline: { status: 'paid', note: `Paid online: ${formatINR(info.amountPaise)}`, by: go.user, at: now } },
    },
    { returnDocument: 'after' },
  );
  if (!b) return 'duplicate';
  if (!['accepted', 'completed'].includes(b.status)) {
    await refundServiceBooking(b._id, 'Booking no longer active', { force: true });
    return 'applied';
  }
  notifyUsers([b.vendor], { type: 'payment', title: 'Online payment received', body: `${formatINR(info.amountPaise)} paid online for "${b.offerTitle}". Your share is settled by Cashfree.`, route: 'VendorBookings', id: String(b._id) }).catch(() => {});
  return 'applied';
}

/** A service booking paid online and then cancelled / declined: full refund (vendor share pulled back). */
async function refundServiceBooking(bookingId, note, { force = false } = {}) {
  const b = await ServiceBooking.findOneAndUpdate({ _id: bookingId, 'payment.status': 'paid', 'payment.method': 'online' }, { 'payment.status': 'refund_pending' }, { returnDocument: 'after' });
  if (!b) return null;
  const go = await GatewayOrder.findOne({ orderId: b.payment.providerOrderId });
  await refundGatewayOrder(go, b.payment.amountPaise, note, 'cancel', { force }).catch((err) => logger.error({ booking: String(b._id), err: err.message }, 'Booking refund failed'));
  return b;
}

function serviceOnlineSettlement(b, amountPaise) {
  const { amountPaise: _paid, ...rest } = settle({ amountPaise, commissionPaise: b.commissionPaise || 0, discountPaise: b.discountPaise || 0, walletPaise: b.walletPaise || 0, commissionBps: b.commissionBps || 0 });
  return rest;
}
/** Cashfree can't send a vendor more than the member pays: the rest (member wallet) is owed by NIVASA (platformOwesVendor). */
const vendorSplitAmount = (st, paidPaise) => Math.min(st.vendorEarningsPaise, paidPaise);

async function orderPaidOnline(go, info) {
  const cur = await ProductOrder.findById(go.ref).lean();
  if (!cur) return 'applied';
  const now = new Date();
  const o = await ProductOrder.findOneAndUpdate(
    { _id: go.ref, 'payment.status': 'unpaid' },
    { $set: { payment: await withSubAdminShare(cur.vendor, { status: 'paid', method: 'online', providerOrderId: go.orderId, paidAt: now, ...orderSettlement(cur, info.amountPaise) }) } },
    { returnDocument: 'after' },
  );
  if (!o) return 'duplicate';
  if (o.status === 'awaiting_payment') {
    const placed = await ProductOrder.findOneAndUpdate({ _id: o._id, status: 'awaiting_payment' }, { status: 'placed', $push: { timeline: { status: 'placed', note: `Paid online: ${formatINR(info.amountPaise)}`, at: now } } }, { returnDocument: 'after' });
    if (placed) {
      notifyUsers([placed.vendor], { type: 'order', title: 'New order (paid online)', body: `${placed.quantity} × ${placed.title} · ${placed.orderNumber}`, route: 'VendorOrders', id: String(placed._id) }).catch(() => {});
      notifyUsers([placed.customer], { type: 'order', title: 'Order placed', body: `${placed.orderNumber}: payment received, the shop will confirm soon.`, route: 'MyOrders', id: String(placed._id) }).catch(() => {});
    }
  } else if (o.status === 'cancelled') {
    // Cancelled (e.g. payment window closed) before the payment arrived: refund it.
    await ProductOrder.updateOne({ _id: o._id }, { 'payment.status': 'refund_pending' });
    const fresh = await GatewayOrder.findById(go._id);
    await refundGatewayOrder(fresh, info.amountPaise, `Order ${o.orderNumber} cancelled`, 'cancel', { force: true }).catch((err) => logger.error({ err: err.message }, 'Order refund failed'));
  }
  return 'applied';
}

/**
 * Refund through Cashfree. Splits are pulled back from the same vendor/society accounts in proportion.
 * force: the order is still "created" in our records while the payment is being applied.
 */
async function refundGatewayOrder(go, amountPaise, note, purpose = 'cancel', { force = false } = {}) {
  assertGatewayReady();
  if (!go || (!force && go.status !== 'paid')) throw conflict('Only a completed online payment can be refunded.', 'NOT_PAID');
  const refundId = `rf_${new mongoose.Types.ObjectId().toHexString()}`;
  const splits = (go.splits || []).map((s) => ({ vendorId: s.vendorId, amountPaise: Math.round((s.amountPaise * amountPaise) / go.amountPaise) })).filter((s) => s.amountPaise > 0);
  await GatewayOrder.updateOne({ _id: go._id }, { $push: { refunds: { refundId, amountPaise, status: 'REQUESTED', purpose, note: note?.slice(0, 200), at: new Date() } } });
  let r;
  try {
    r = await provider.refundOrder({ orderId: go.orderId, refundId, amountPaise, note, splits });
  } catch (err) {
    await GatewayOrder.updateOne({ _id: go._id, 'refunds.refundId': refundId }, { $set: { 'refunds.$.status': 'FAILED', 'refunds.$.updatedAt': new Date() } });
    throw err;
  }
  await applyGatewayRefund(go.orderId, refundId, r.refund_status || 'PENDING');
  return { refundId, status: r.refund_status || 'PENDING' };
}

/** Refund status from the API or the REFUND_STATUS_WEBHOOK. Each refund changes our records once. */
async function applyGatewayRefund(orderId, refundId, providerStatus) {
  const final = providerStatus === 'SUCCESS' ? 'SUCCESS' : ['CANCELLED', 'REJECTED'].includes(providerStatus) ? 'FAILED' : 'PENDING';
  const go = await GatewayOrder.findOneAndUpdate(
    { orderId, refunds: { $elemMatch: { refundId, status: { $nin: ['SUCCESS', 'FAILED'] } } } },
    { $set: { 'refunds.$.status': final, 'refunds.$.updatedAt': new Date() } },
    { returnDocument: 'after' },
  );
  if (!go || final !== 'SUCCESS') return go ? `refund_${final.toLowerCase()}` : 'refund_unknown';
  const rf = go.refunds.find((r) => r.refundId === refundId);
  if (rf.purpose === 'duplicate') return 'refund_duplicate';
  const now = new Date();
  if (go.kind === 'invoice') {
    await applyRefund(go.providerPaymentId, rf.amountPaise, refundId);
  } else if (go.kind === 'facility') {
    const b = await FacilityBooking.findOneAndUpdate({ _id: go.ref }, { 'payment.status': 'refunded', 'payment.refundedAt': now }, { returnDocument: 'after' });
    if (b) {
      await postLedgerEntry({ society: b.society, direction: 'debit', amountPaise: rf.amountPaise, account: 'gateway', category: 'Facility booking refund', entryType: 'refund', sourceType: 'payment', sourceId: go._id, memo: `Refund ${refundId}`, eventKey: `refund:${refundId}` });
      notifyUsers([b.user], { society: b.society, type: 'payment', title: 'Refund done', body: `${formatINR(rf.amountPaise)} refunded for your ${b.date} booking.`, route: 'Bookings' }).catch(() => {});
    }
  } else if (go.kind === 'booking') {
    const b = await ServiceBooking.findOneAndUpdate({ _id: go.ref }, { 'payment.status': 'refunded', 'payment.refundedAt': now }, { returnDocument: 'after' });
    if (b) notifyUsers([b.customer], { type: 'payment', title: 'Refund done', body: `${formatINR(rf.amountPaise)} refunded for "${b.offerTitle}".`, route: 'MyServiceBookings', id: String(b._id) }).catch(() => {});
  } else if (go.kind === 'order') {
    const o = await ProductOrder.findOneAndUpdate({ _id: go.ref }, { 'payment.status': 'refunded', 'payment.refundedAt': now }, { returnDocument: 'after' });
    if (o) notifyUsers([o.customer], { type: 'order', title: 'Refund done', body: `${formatINR(rf.amountPaise)} refunded for order ${o.orderNumber}.`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
  }
  return 'refund_success';
}

/** Signed, idempotent Cashfree webhook. Payment events only trigger a server-side sync. */
async function handleCashfreeWebhook(rawBody, signature, timestamp) {
  if (!gatewayReady() || !provider.verifyWebhookSignature(rawBody, signature, timestamp)) throw badRequest('Invalid webhook signature');
  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw badRequest('Invalid webhook body');
  }
  const eventId = sha256(rawBody);
  try {
    await PaymentWebhookEvent.create({ provider: 'cashfree', eventId, event: String(payload.type || ''), payloadHash: eventId });
  } catch (err) {
    if (err.code === 11000) return 'duplicate';
    throw err;
  }
  let outcome = 'ignored';
  try {
    const type = String(payload.type || '');
    if (type.startsWith('PAYMENT_')) {
      const orderId = payload.data?.order?.order_id;
      const go = orderId ? await syncGatewayOrder(String(orderId), 'webhook') : null;
      outcome = go ? go.status : 'unknown_order';
    } else if (type.startsWith('REFUND')) {
      const r = payload.data?.refund;
      if (r?.order_id && r?.refund_id) outcome = await applyGatewayRefund(String(r.order_id), String(r.refund_id), r.refund_status);
    }
    await PaymentWebhookEvent.updateOne({ provider: 'cashfree', eventId }, { processedAt: new Date(), outcome });
  } catch (err) {
    await PaymentWebhookEvent.deleteOne({ provider: 'cashfree', eventId });
    throw err;
  }
  return outcome;
}

// ---------- hosted checkout + return pages (opened by the app in a browser) ----------
const htmlEscape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function payPage(res, { title, body, script, nonce, status = 200 }) {
  res.status(status);
  res.set('Cache-Control', 'no-store');
  res.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${nonce}' https://sdk.cashfree.com; connect-src https://*.cashfree.com; frame-src https://*.cashfree.com; img-src https: data:; style-src 'unsafe-inline' https://*.cashfree.com; font-src https: data:; base-uri 'none'; form-action https:`,
  );
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)} · NIVASA</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f4ef;color:#1d2433;display:flex;min-height:100vh;align-items:center;justify-content:center}main{background:#fff;max-width:420px;width:calc(100% - 32px);border-radius:16px;padding:28px 22px;box-shadow:0 6px 24px rgba(0,0,0,.08);text-align:center}h1{font-size:20px;margin:0 0 4px;color:#0f3d3e}.amt{font-size:28px;font-weight:700;margin:14px 0}.badge{display:inline-block;background:#fff3cd;color:#7a5b00;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:600;margin-top:8px}.btn{display:inline-block;margin-top:18px;background:#0f3d3e;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:600}.muted{color:#6b7280;font-size:14px}</style>
</head><body><main><h1>NIVASA</h1>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`);
}

async function checkoutPage(req, res) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const orderId = String(req.params.orderId || '');
  const go = GATEWAY_ORDER_ID.test(orderId) && safeEqual(checkoutToken(orderId), String(req.query.t || '')) ? await GatewayOrder.findOne({ orderId }).select('+sessionId') : null;
  if (!go) return payPage(res, { title: 'Payment', nonce, status: 404, body: '<p class="muted">This payment link is not valid. Go back to the app and try again.</p>' });
  const back = `${APP_RETURN_URL}?order_id=${encodeURIComponent(orderId)}&status=${go.status}`;
  const test = go.mode === 'sandbox' ? '<div class="badge">Test mode — no real money is charged</div>' : '';
  if (go.status !== 'created' || (go.expiresAt && go.expiresAt < new Date())) {
    return payPage(res, { title: 'Payment', nonce, body: `<p class="muted">${go.status === 'paid' ? 'This payment is already complete.' : 'This payment link has expired. Go back to the app and try again.'}</p><a class="btn" href="${htmlEscape(back)}">Back to NIVASA</a>` });
  }
  const mode = go.mode === 'production' ? 'production' : 'sandbox';
  payPage(res, {
    title: 'Pay securely',
    nonce,
    body: `${test}<div class="amt">${htmlEscape(formatINR(go.amountPaise))}</div><p id="msg" class="muted">Opening secure Cashfree checkout…</p><noscript><p class="muted">Turn on JavaScript to pay.</p></noscript><script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script>`,
    script: `(function(){var m=document.getElementById('msg');function go(){try{var cf=Cashfree({mode:${JSON.stringify(mode)}});cf.checkout({paymentSessionId:${JSON.stringify(go.sessionId).replace(/</g, '\\u003c')},redirectTarget:"_self"});}catch(e){m.textContent='Could not open the payment page. Go back to the app and try again.';}}if(window.Cashfree){go();}else{window.addEventListener('load',function(){if(window.Cashfree){go();}else{m.textContent='Could not load the payment page. Check your internet and try again.';}});}})();`,
  });
}

async function checkoutReturnPage(req, res) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const orderId = String(req.query.order_id || '');
  if (!GATEWAY_ORDER_ID.test(orderId)) return payPage(res, { title: 'Payment', nonce, status: 400, body: '<p class="muted">Unknown payment.</p>' });
  let go = await GatewayOrder.findOne({ orderId });
  if (!go) return payPage(res, { title: 'Payment', nonce, status: 404, body: '<p class="muted">Unknown payment.</p>' });
  go = (await syncGatewayOrder(orderId, 'return').catch((err) => logger.warn({ orderId, err: err.message }, 'Return sync failed'))) || go;
  const status = go.status === 'paid' ? 'paid' : go.status === 'created' ? (go.lastError ? 'failed' : 'pending') : go.status;
  const back = `${APP_RETURN_URL}?order_id=${encodeURIComponent(orderId)}&status=${status}`;
  const text = { paid: 'Payment successful.', pending: 'We are confirming your payment with the bank…', failed: go.lastError || 'Payment was not completed.', expired: 'This payment link expired.', amount_mismatch: 'We could not confirm this payment. Contact support.' }[status] || 'Payment status updated.';
  payPage(res, {
    title: 'Payment',
    nonce,
    body: `${go.mode === 'sandbox' ? '<div class="badge">Test mode</div>' : ''}<div class="amt">${htmlEscape(formatINR(go.amountPaise))}</div><p>${htmlEscape(text)}</p><a class="btn" href="${htmlEscape(back)}">Back to NIVASA</a>`,
    script: `setTimeout(function(){location.href=${JSON.stringify(back)};},600);`,
  });
}

async function ownGatewayOrder(req) {
  const orderId = String(req.params.orderId || '');
  if (!GATEWAY_ORDER_ID.test(orderId)) throw notFound('Payment');
  const go = await GatewayOrder.findOne({ orderId, user: req.user._id });
  if (!go) throw notFound('Payment');
  return go;
}
async function checkoutStatus(req, res) {
  res.json(presentCheckout(await ownGatewayOrder(req)));
}
async function refreshCheckout(req, res) {
  const go = await ownGatewayOrder(req);
  res.json(presentCheckout((await syncGatewayOrder(go.orderId, 'app')) || go));
}

// ---------- pay endpoints ----------
/** Member pays a confirmed facility booking's fee (money to the society like dues). */
async function payFacilityBooking(req, res) {
  const b = await FacilityBooking.findOne({ _id: req.valid.params.id, society: req.societyId, user: req.user._id }).populate('facility', 'name');
  if (!b) throw notFound('Booking');
  if (b.status !== 'confirmed') throw conflict('You can pay once the booking is confirmed.', 'INVALID_TRANSITION');
  if (!(b.feePaise > 0)) throw badRequest('This booking has no fee to pay.');
  if (b.payment?.status && b.payment.status !== 'unpaid') throw conflict('This booking fee is already paid.', 'ALREADY_PAID');
  const society = await Society.findById(req.societyId).lean();
  const availability = paymentAvailability(society);
  if (!availability.available || !gatewayReady()) throw unavailable(availability.reason || 'Online payment is not available yet.', 'PAYMENTS_UNAVAILABLE');
  const go = await startGatewayCheckout({ kind: 'facility', ref: b._id, society: society._id, user: req.user, amountPaise: b.feePaise, splits: societySplits(society, b.feePaise), note: `${b.facility?.name || 'Facility'} ${b.date}` });
  await FacilityBooking.updateOne({ _id: b._id, 'payment.status': { $in: ['unpaid', null] } }, { 'payment.providerOrderId': go.orderId });
  res.status(201).json(presentCheckout(go));
}

/** Vendor's Cashfree vendor id for a split, refreshing a "pending" account once. */
async function vendorSplit(vendorUserId, amountPaise) {
  let p = await VendorProfile.findOne({ user: vendorUserId }).select('payout kycStatus').lean();
  if (p?.payout?.status === 'pending' || (p?.kycStatus === 'approved' && ['not_created', 'failed', undefined].includes(p?.payout?.status))) {
    await ensureVendorPayout(vendorUserId).catch(() => null);
    p = await VendorProfile.findOne({ user: vendorUserId }).select('payout').lean();
  }
  if (p?.payout?.status !== 'active' || !p.payout.cfVendorId) {
    throw conflict("This seller can't accept online payments yet. Please choose cash / pay on delivery.", 'VENDOR_PAYOUT_NOT_READY');
  }
  return amountPaise > 0 ? [{ vendorId: p.payout.cfVendorId, amountPaise }] : [];
}

/** Member pays a completed service booking online (listed price only). */
async function payServiceBooking(req, res) {
  const b = await ServiceBooking.findOne({ _id: req.valid.params.id, customer: req.user._id }).lean();
  if (!b) throw notFound('Booking');
  if (b.payment?.status && b.payment.status !== 'unpaid') throw conflict('This booking is already paid.', 'ALREADY_PAID');
  if (!['accepted', 'completed'].includes(b.status)) throw conflict('You can pay online once the vendor accepts the booking.', 'INVALID_TRANSITION');
  if (b.pricingVersion !== 2 || !(b.payablePaise >= 100)) throw conflict('This service has no fixed price — pay the vendor directly.', 'NO_FIXED_PRICE');
  assertGatewayReady();
  const s = serviceOnlineSettlement(b, b.payablePaise);
  const splits = await vendorSplit(b.vendor, vendorSplitAmount(s, b.payablePaise));
  const go = await startGatewayCheckout({ kind: 'booking', ref: b._id, user: req.user, amountPaise: b.payablePaise, splits, note: b.offerTitle });
  res.status(201).json(presentCheckout(go));
}

// ======================= Vendor payout account (Cashfree Easy Split vendor) =======================
/** Cashfree vendor status → our payout status + what the admin / vendor should know. */
const CF_VENDOR_STATUS = {
  ACTIVE: ['active', null],
  IN_BENE_CREATION: ['pending', 'Cashfree is setting up the payout account.'],
  IN_BANK_VALIDATION: ['pending', 'Cashfree is verifying the bank account.'],
  IN_KYC_REVIEW: ['pending', 'Cashfree is reviewing the KYC documents.'],
  BANK_VALIDATION_FAILED: ['failed', 'Cashfree could not verify the bank account: the account holder name must match the bank’s records. Correct the bank details (reject the KYC, then Edit KYC details) and press Create / refresh.'],
  BENE_CREATION_FAILED: ['failed', 'Cashfree could not register the bank account. Check the account number and IFSC, then press Create / refresh.'],
  ACTION_REQUIRED: ['failed', 'Cashfree rejected one or more KYC documents. Upload a clear new photo (reject the KYC, then Edit KYC details) and press Create / refresh.'],
  ON_HOLD: ['failed', 'Cashfree put the account on hold: documents are missing or not clear enough.'],
  BLOCKED: ['blocked', 'Cashfree blocked this vendor account.'],
  DELETED: ['blocked', 'This vendor account was deleted on Cashfree.'],
};
const CF_DOC_MAX_BYTES = 2 * 1024 * 1024;
const CF_DOC_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);
const cfName = (s) => String(s || '').replace(/[^A-Za-z0-9 ./&-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const presentPayout = (p) => ({
  status: p?.payout?.status || 'not_created',
  cfVendorId: p?.payout?.cfVendorId || null,
  providerStatus: p?.payout?.providerStatus || null,
  message: p?.payout?.message || null,
  updatedAt: p?.payout?.updatedAt || null,
  documents: (p?.payout?.docs || []).map((d) => ({ docType: d.docType, status: d.status || null, remarks: d.remarks || null, at: d.at || null })),
  ready: p?.payout?.status === 'active',
  available: gatewayReady(),
});

/** What a vendor still needs before Cashfree will accept it (null when complete). */
function payoutMissing(p, user) {
  if (!user?.email) return 'Add an email address to this vendor account — Cashfree needs it.';
  if (!/^[6-9]\d{9}$/.test(user.phone || '')) return 'The vendor account has no valid mobile number.';
  if (!p.bankAccountEnc || !p.bankIfsc || !p.panEnc) return 'KYC bank account / PAN details are missing.';
  if (!p.lineOfBusiness) return 'Choose the vendor’s line of business (Cashfree details) — Cashfree needs it.';
  return null;
}

/** Vendor details Cashfree keeps (create + update share them). Decrypted only for this call. */
function cashfreeVendorDetails(p, user) {
  return {
    name: cfName(p.shopName || p.businessName || user.name) || 'NIVASA vendor',
    email: user.email,
    phone: user.phone,
    verify_account: env.CASHFREE_ENV === 'production',
    dashboard_access: false,
    bank: { account_number: decryptKyc(p.bankAccountEnc), account_holder: cfName(p.bankAccountHolder || user.name) || 'Account holder', ifsc: p.bankIfsc },
    kyc_details: { account_type: p.businessType === 'business' ? 'BUSINESS' : 'INDIVIDUAL', business_type: p.lineOfBusiness, pan: decryptKyc(p.panEnc), ...(p.gstin ? { gst: p.gstin } : {}) },
  };
}

/**
 * Uploads the PAN card file to Cashfree (vendor-docs API) unless this same file was already accepted there.
 * Only the PAN is sent: Cashfree requires PAN for every vendor; Aadhaar stays with NIVASA.
 */
async function uploadPayoutDocs(p, vendorId, storedDocs) {
  // Read the stored list as plain objects (copies of Mongoose subdocuments lose their fields).
  const docs = (storedDocs || (await VendorProfile.findById(p._id).select('payout.docs').lean())?.payout?.docs || []).map((d) => ({ ...d }));
  if (!p.panPhoto) return docs;
  const prev = docs.find((d) => d.docType === 'PAN');
  // Same file already with Cashfree → don't send it again (a file Cashfree rejected must be replaced, not re-sent);
  // only our own failed attempts (network, size, format) are retried.
  if (prev && String(prev.media) === String(p.panPhoto) && prev.status !== 'failed') return docs;
  const media = await UploadedMedia.findById(p.panPhoto).lean();
  const entry = { docType: 'PAN', media: p.panPhoto, at: new Date() };
  if (!media) Object.assign(entry, { status: 'failed', remarks: 'The PAN card file is missing — upload it again in the KYC.' });
  else if (!CF_DOC_TYPES.has(media.mimeType)) Object.assign(entry, { status: 'failed', remarks: 'Cashfree accepts JPG, PNG or PDF — upload the PAN card in one of those formats.' });
  else if (media.size > CF_DOC_MAX_BYTES) Object.assign(entry, { status: 'failed', remarks: 'The PAN card file is over 2 MB (Cashfree’s limit) — upload a smaller photo.' });
  else {
    try {
      const buffer = await fs.readFile(resolveStoragePath(media.storageKey));
      const r = await provider.uploadVendorDoc(vendorId, { docType: 'PAN', docValue: decryptKyc(p.panEnc), buffer, mimeType: media.mimeType, fileName: `pan.${media.mimeType === 'application/pdf' ? 'pdf' : media.mimeType === 'image/png' ? 'png' : 'jpg'}` });
      Object.assign(entry, { status: r?.status || 'IN_REVIEW', remarks: r?.remarks || null });
    } catch (err) {
      Object.assign(entry, { status: 'failed', remarks: String(err.message || 'Upload failed').slice(0, 200) });
    }
  }
  return [...docs.filter((d) => d.docType !== 'PAN'), entry];
}

/**
 * Creates the vendor's Cashfree Easy Split account from the approved KYC, sends changed details as an update,
 * uploads the PAN card, and records Cashfree's status. Never throws for Cashfree errors — they are saved as
 * `failed` with Cashfree's message so the admin sees what to fix.
 */
async function ensureVendorPayout(userId) {
  assertGatewayReady();
  const p = await VendorProfile.findOne({ user: userId }).select('+bankAccountEnc +panEnc +payout.syncedHash');
  if (!p || p.kycStatus !== 'approved') throw conflict("Approve the vendor's KYC first.", 'KYC_REQUIRED');
  const user = await User.findById(userId).select('name email phone').lean();
  const vendorId = p.payout?.cfVendorId || `nv${userId}`;
  const save = (patch) => {
    const $set = { 'payout.provider': 'cashfree', 'payout.cfVendorId': vendorId, 'payout.updatedAt': new Date() };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) $set[`payout.${k}`] = v;
    return VendorProfile.updateOne({ _id: p._id }, { $set });
  };
  const result = async () => presentPayout(await VendorProfile.findById(p._id).select('payout').lean());
  const missing = payoutMissing(p, user);
  if (missing) {
    await save({ status: 'failed', providerStatus: p.payout?.providerStatus || null, message: missing });
    return result();
  }
  const patch = await cashfreeSync({ vendorId, known: Boolean(p.payout?.cfVendorId), prevHash: p.payout?.syncedHash, details: cashfreeVendorDetails(p, user), uploadDocs: () => uploadPayoutDocs(p, vendorId), saveHash: (syncedHash) => save({ syncedHash }) });
  await save(patch);
  return result();
}
const humanizeCf = (s) => String(s || '').toLowerCase().replace(/_/g, ' ');

/**
 * Shared Cashfree Easy Split sync (vendors and societies): creates the vendor if needed, sends changed details as an
 * update, uploads documents, and turns Cashfree's answer into our payout patch. Never throws for Cashfree errors —
 * they come back as `failed` with Cashfree's message.
 */
async function cashfreeSync({ vendorId, known, prevHash, details, uploadDocs, saveHash }) {
  const hash = sha256(JSON.stringify(details));
  let docs;
  let syncedHash;
  try {
    let v = null;
    if (known) {
      v = await provider.getVendor(vendorId).catch((err) => {
        if (err.providerStatus === 404 || /not exist|not found/i.test(err.message)) return null;
        throw err;
      });
    }
    if (!v) {
      try {
        v = await provider.createVendor({ vendor_id: vendorId, status: 'ACTIVE', ...details });
        syncedHash = hash;
      } catch (err) {
        if (!/already exist/i.test(err.message)) throw err;
        v = await provider.getVendor(vendorId);
      }
    }
    if (syncedHash !== hash && prevHash !== hash) {
      // Details changed since the last sync (or the vendor pre-dates this record): send them as an update.
      await provider.updateVendor(vendorId, details);
      syncedHash = hash;
    }
    if (syncedHash) await saveHash(syncedHash);
    docs = await uploadDocs();
    v = await provider.getVendor(vendorId).catch(() => v);
    // Cashfree's verdict per document (related_docs) → our record.
    for (const rd of v?.related_docs || []) {
      const d = docs.find((x) => x.docType === rd.doc_type);
      if (d) Object.assign(d, { status: rd.status || d.status, remarks: rd.remarks || null });
    }
    const [status, base] = CF_VENDOR_STATUS[v?.status] || ['pending', v?.status ? `Cashfree status: ${humanizeCf(v.status)}.` : 'Waiting for Cashfree.'];
    const docProblems = docs.filter((d) => ['failed', 'ACTION_REQUIRED', 'REJECTED'].includes(d.status)).map((d) => `${d.docType === 'PAN' ? 'PAN card' : d.docType}: ${d.remarks || 'rejected'}`);
    const rdProblems = (v?.related_docs || []).filter((rd) => ['ACTION_REQUIRED', 'REJECTED'].includes(rd.status) && rd.remarks && !docs.some((d) => d.docType === rd.doc_type)).map((rd) => `${humanizeCf(rd.doc_type)}: ${rd.remarks}`);
    const problems = [...docProblems, ...rdProblems];
    let message = base;
    if (status === 'pending') message = `${base}${env.CASHFREE_ENV === 'sandbox' ? ' In test mode this takes about 10 minutes.' : ''}`;
    if (problems.length) message = `${status === 'active' ? '' : `${message} `}${problems.join(' · ')}`;
    return { status, providerStatus: v?.status || null, message: message ? message.slice(0, 300) : null, docs };
  } catch (err) {
    return { status: 'failed', providerStatus: null, message: String(err.message || 'Cashfree request failed').slice(0, 300), ...(docs ? { docs } : {}) };
  }
}

async function platformVendorPayout(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const payout = await ensureVendorPayout(user._id);
  await audit(req, { action: 'platform.vendor_payout_sync', targetType: 'User', targetId: user._id, summary: `Cashfree payout account: ${payout.status}` });
  res.json(payout);
}

/**
 * Master Admin fills in what Cashfree needs that isn't verified KYC: line of business, GSTIN and the account email
 * (works after approval too). Then the payout account is created / updated straight away.
 */
const payoutDetailsBody = z
  .object({
    lineOfBusiness: z.enum(CF_LINES_OF_BUSINESS, { error: 'Choose the line of business from the list' }).optional(),
    gstin: z.union([z.string().trim().toUpperCase().regex(GSTIN_RX, 'Enter a valid 15-character GSTIN, e.g. 27ABCDE1234F1Z5'), z.literal(''), z.null()]).optional(),
    email: email.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Send lineOfBusiness, gstin or email');

async function setVendorPayoutDetails(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const b = req.valid.body;
  const p = await VendorProfile.findOne({ user: user._id }).select('+panEnc');
  if (!p) throw notFound('Vendor profile');
  const changes = {};
  if (b.email !== undefined) {
    if (await User.exists({ email: b.email, _id: { $ne: user._id } })) throw conflict('Another account already uses this email.', 'EMAIL_EXISTS');
    await User.updateOne({ _id: user._id }, { $set: { email: b.email } });
    changes.email = 'changed';
  }
  if (b.gstin) assertGstinMatchesPan(b.gstin, p.panEnc ? decryptKyc(p.panEnc) : null);
  if (b.lineOfBusiness !== undefined) (changes.lineOfBusiness = { from: p.lineOfBusiness || null, to: b.lineOfBusiness }), (p.lineOfBusiness = b.lineOfBusiness);
  if (b.gstin !== undefined) (changes.gstin = b.gstin ? 'set' : 'cleared'), (p.gstin = b.gstin || undefined);
  await p.save();
  await audit(req, { action: 'platform.vendor_payout_details', targetType: 'User', targetId: user._id, summary: `Cashfree details updated (${Object.keys(changes).join(', ')})`, changes });
  const payout = gatewayReady() && p.kycStatus === 'approved' ? await ensureVendorPayout(user._id) : presentPayout(await VendorProfile.findById(p._id).select('payout').lean());
  const fresh = await loadVendorProfile(user._id);
  res.json({ profile: presentVendorProfile(fresh, 900), payout, hasEmail: Boolean(b.email || (await User.findById(user._id).select('email').lean())?.email) });
}

async function vendorRefreshPayout(req, res) {
  const p = await VendorProfile.findOne({ user: req.user._id }).select('payout kycStatus').lean();
  if (!gatewayReady() || p?.kycStatus !== 'approved') return res.json(presentPayout(p));
  // Vendors may only refresh an account that exists on Cashfree; creation happens on KYC approval / by the Master Admin.
  if (!p?.payout?.cfVendorId || (p.payout.status === 'failed' && !p.payout.providerStatus)) return res.json(presentPayout(p));
  res.json(await ensureVendorPayout(req.user._id));
}

// ======================= Society payout account (skills/society-payouts) =======================
// A society's own Cashfree Easy Split vendor: member dues / facility fees go 100% to the society's bank (no NIVASA
// commission — societySplits sends the full amount). Master Admin or a Partner with societies.manage enters the KYC;
// only the owner creates / refreshes the Cashfree account (moving money to a bank account stays owner-only).
const SOCIETY_KYC_DOCS = ['panPhoto', 'aadhaarFront', 'aadhaarBack'];
const SOCIETY_KYC_SECRET = '+payoutKyc.panEnc +payoutKyc.aadhaarEnc +payoutKyc.bankAccountEnc +payout.syncedHash';
const societyPayoutKycBody = z
  .object({
    legalName: text(120, 2),
    accountType: z.enum(['individual', 'business']).default('business'),
    lineOfBusiness: z.enum(CF_LINES_OF_BUSINESS, { error: 'Choose the line of business from the list' }),
    gstin: z.union([z.string().trim().toUpperCase().regex(GSTIN_RX, 'Enter a valid 15-character GSTIN, e.g. 27ABCDE1234F1Z5'), z.literal('')]).optional(),
    address: optText(300),
    city: optText(80),
    contactName: text(120, 2),
    contactEmail: email,
    contactPhone: z.string().transform(digitsOnly).refine((v) => /^[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit mobile number'),
    // Secrets: send to set or change; leave out to keep the saved value.
    pan: z.string().trim().toUpperCase().regex(PAN_RX, 'Enter a valid PAN, e.g. ABCDE1234F').optional(),
    aadhaar: z.string().transform(digitsOnly).refine((v) => /^[2-9]\d{11}$/.test(v) && verhoeffValid(v), 'Enter a valid 12-digit Aadhaar number').optional(),
    bankAccountHolder: text(120, 2),
    bankAccountNumber: z.string().transform(digitsOnly).refine((v) => /^\d{9,18}$/.test(v), 'Enter a valid bank account number (9 to 18 digits)').optional(),
    bankIfsc: z.string().trim().toUpperCase().regex(IFSC_RX, 'Enter a valid IFSC, e.g. SBIN0001234'),
    bankName: optText(120),
    panPhoto: objectId.optional(),
    aadhaarFront: objectId.optional(),
    aadhaarBack: objectId.optional(),
  })
  .strict();

function presentSocietyPayoutKyc(s, docTtl = 600) {
  const k = s?.payoutKyc || {};
  return {
    status: k.status || 'not_submitted',
    legalName: k.legalName || null,
    accountType: k.accountType || 'business',
    lineOfBusiness: k.lineOfBusiness || null,
    gstin: k.gstin || null,
    address: k.address || null,
    city: k.city || null,
    contactName: k.contactName || null,
    contactEmail: k.contactEmail || null,
    contactPhone: k.contactPhone || null,
    pan: maskTail(k.panLast4, 10),
    aadhaar: k.aadhaarLast4 ? `XXXX XXXX ${k.aadhaarLast4}` : null,
    bankAccountHolder: k.bankAccountHolder || null,
    bankAccount: maskTail(k.bankAccountLast4, 10),
    bankIfsc: k.bankIfsc || null,
    bankName: k.bankName || null,
    documents: Object.fromEntries(SOCIETY_KYC_DOCS.map((d) => [d, docOut(k[d], docTtl)])),
    submittedAt: k.submittedAt || null,
    submittedBy: k.submittedBy?.name || null,
  };
}

async function societyPayoutView(societyId, user) {
  const s = await Society.findById(societyId).select('name payoutKyc payout payments').populate([...SOCIETY_KYC_DOCS.map((d) => `payoutKyc.${d}`), { path: 'payoutKyc.submittedBy', select: 'name' }]).lean();
  if (!s) throw notFound('Society');
  return {
    society: { _id: s._id, name: s.name },
    kyc: presentSocietyPayoutKyc(s),
    payout: presentPayout(s),
    payments: { onlineEnabled: Boolean(s.payments?.onlineEnabled), settlementMode: s.payments?.settlementMode || 'none', linkedAccountId: s.payments?.linkedAccountId || null },
    commissionPercent: 0,
    canSync: user?.platformRole === 'super_admin',
  };
}

async function getSocietyPayoutKyc(req, res) {
  res.json(await societyPayoutView(req.valid.params.id, req.user));
}

/** Master Admin / Partner saves the society's payout KYC (PAN, Aadhaar, bank, business details). */
async function saveSocietyPayoutKyc(req, res) {
  const b = req.valid.body;
  const s = await Society.findById(req.valid.params.id).select(SOCIETY_KYC_SECRET);
  if (!s) throw notFound('Society');
  const k = s.payoutKyc || {};
  const pan = b.pan || (k.panEnc ? decryptKyc(k.panEnc) : null);
  const problems = [];
  if (!pan) problems.push({ path: 'pan', message: 'Enter the PAN' });
  if (!b.aadhaar && !k.aadhaarEnc) problems.push({ path: 'aadhaar', message: 'Enter the Aadhaar number' });
  if (!b.bankAccountNumber && !k.bankAccountEnc) problems.push({ path: 'bankAccountNumber', message: 'Enter the bank account number' });
  for (const d of SOCIETY_KYC_DOCS) if (!b[d] && !k[d]) problems.push({ path: d, message: d === 'panPhoto' ? 'Upload the PAN card' : `Upload the Aadhaar ${d === 'aadhaarFront' ? 'front' : 'back'}` });
  if (problems.length) throw new AppError(400, 'VALIDATION_ERROR', problems[0].message, problems);
  if (b.gstin) assertGstinMatchesPan(b.gstin, pan);
  // Only newly chosen files must be this admin's own society_kyc uploads.
  const fresh = SOCIETY_KYC_DOCS.filter((d) => b[d] && String(b[d]) !== String(k[d] || ''));
  if (fresh.length) await claimMedia(fresh.map((d) => b[d]), { owner: req.user._id, purpose: 'society_kyc', max: 3 });
  const $set = {
    'payoutKyc.status': 'submitted',
    'payoutKyc.legalName': b.legalName,
    'payoutKyc.accountType': b.accountType,
    'payoutKyc.lineOfBusiness': b.lineOfBusiness,
    'payoutKyc.gstin': b.gstin || null,
    'payoutKyc.address': b.address || null,
    'payoutKyc.city': b.city || null,
    'payoutKyc.contactName': b.contactName,
    'payoutKyc.contactEmail': b.contactEmail,
    'payoutKyc.contactPhone': b.contactPhone,
    'payoutKyc.bankAccountHolder': b.bankAccountHolder,
    'payoutKyc.bankIfsc': b.bankIfsc,
    'payoutKyc.bankName': b.bankName || null,
    'payoutKyc.submittedAt': new Date(),
    'payoutKyc.submittedBy': req.user._id,
  };
  if (b.pan) Object.assign($set, { 'payoutKyc.panEnc': encryptKyc(b.pan), 'payoutKyc.panLast4': b.pan.slice(-4) });
  if (b.aadhaar) Object.assign($set, { 'payoutKyc.aadhaarEnc': encryptKyc(b.aadhaar), 'payoutKyc.aadhaarLast4': b.aadhaar.slice(-4) });
  if (b.bankAccountNumber) Object.assign($set, { 'payoutKyc.bankAccountEnc': encryptKyc(b.bankAccountNumber), 'payoutKyc.bankAccountLast4': b.bankAccountNumber.slice(-4) });
  for (const d of SOCIETY_KYC_DOCS) if (b[d]) $set[`payoutKyc.${d}`] = b[d];
  await Society.updateOne({ _id: s._id }, { $set });
  const changed = ['pan', 'aadhaar', 'bankAccountNumber', ...SOCIETY_KYC_DOCS].filter((f) => b[f] !== undefined);
  await audit(req, { action: 'society.payout_kyc_saved', society: s._id, targetType: 'Society', targetId: s._id, summary: `Payout KYC saved for ${s.name}`, changes: { legalName: b.legalName, ifsc: b.bankIfsc, updated: changed } });
  res.json(await societyPayoutView(s._id, req.user));
}

/** Cashfree vendor details for a society (decrypted only for this call). */
function cashfreeSocietyDetails(k, name) {
  return {
    name: cfName(k.legalName || name) || 'NIVASA society',
    email: k.contactEmail,
    phone: k.contactPhone,
    verify_account: env.CASHFREE_ENV === 'production',
    dashboard_access: false,
    bank: { account_number: decryptKyc(k.bankAccountEnc), account_holder: cfName(k.bankAccountHolder || k.legalName) || 'Account holder', ifsc: k.bankIfsc },
    kyc_details: { account_type: k.accountType === 'individual' ? 'INDIVIDUAL' : 'BUSINESS', business_type: k.lineOfBusiness, pan: decryptKyc(k.panEnc), ...(k.gstin ? { gst: k.gstin } : {}) },
  };
}

/**
 * Creates / refreshes the society's Cashfree Easy Split vendor (id ns<societyId>). When Cashfree marks it ACTIVE the
 * society's online collection switches to cashfree_split with this vendor, so member payments settle to its bank.
 */
async function ensureSocietyPayout(societyId) {
  assertGatewayReady();
  const s = await Society.findById(societyId).select(SOCIETY_KYC_SECRET);
  if (!s) throw notFound('Society');
  const k = s.payoutKyc || {};
  if (k.status !== 'submitted' && k.status !== 'approved') throw conflict('Save the society payout KYC first.', 'KYC_REQUIRED');
  const vendorId = s.payout?.cfVendorId || `ns${s._id}`;
  const save = (patch) => {
    const $set = { 'payout.provider': 'cashfree', 'payout.cfVendorId': vendorId, 'payout.updatedAt': new Date() };
    for (const [key, v] of Object.entries(patch)) if (v !== undefined) $set[`payout.${key}`] = v;
    return Society.updateOne({ _id: s._id }, { $set });
  };
  const missing = !k.contactEmail || !/^[6-9]\d{9}$/.test(k.contactPhone || '') ? 'Add the society contact email and mobile number.' : !k.bankAccountEnc || !k.bankIfsc || !k.panEnc ? 'Bank account / PAN details are missing.' : !k.lineOfBusiness ? 'Choose the line of business.' : null;
  let patch;
  if (missing) patch = { status: 'failed', providerStatus: s.payout?.providerStatus || null, message: missing };
  else {
    const stored = (s.toObject().payout?.docs || []).map((d) => ({ ...d }));
    patch = await cashfreeSync({ vendorId, known: Boolean(s.payout?.cfVendorId), prevHash: s.payout?.syncedHash, details: cashfreeSocietyDetails(k, s.name), uploadDocs: () => uploadPayoutDocs({ panPhoto: k.panPhoto, panEnc: k.panEnc }, vendorId, stored), saveHash: (syncedHash) => save({ syncedHash }) });
  }
  await save(patch);
  if (patch.status === 'active') {
    await Society.updateOne({ _id: s._id }, { $set: { 'payoutKyc.status': 'approved', 'payments.onlineEnabled': true, 'payments.settlementMode': 'cashfree_split', 'payments.linkedAccountId': vendorId, 'payments.verifiedAt': new Date() } });
  } else if (patch.status === 'blocked' && s.payments?.settlementMode === 'cashfree_split' && s.payments?.linkedAccountId === vendorId) {
    // A blocked account can't receive money: stop online collection rather than fail every checkout.
    await Society.updateOne({ _id: s._id }, { $set: { 'payments.onlineEnabled': false } });
  }
  return patch.status;
}

async function syncSocietyPayout(req, res) {
  const status = await ensureSocietyPayout(req.valid.params.id);
  await audit(req, { action: 'society.payout_sync', society: req.valid.params.id, targetType: 'Society', targetId: req.valid.params.id, summary: `Cashfree payout account: ${status}` });
  res.json(await societyPayoutView(req.valid.params.id, req.user));
}

/** Society payout KYC documents uploaded by a Master Admin / Partner (private, owner = the uploader). */
async function societyKycUpload(req, res) {
  if (!req.file) throw badRequest('Choose a file to upload');
  if (req.body?.purpose !== 'society_kyc') throw badRequest('purpose must be society_kyc');
  const media = await storeUpload(req.file, { owner: req.user._id, society: null, purpose: 'society_kyc' });
  res.status(201).json({ _id: media._id, url: mediaUrl(media, 600), mimeType: media.mimeType, size: media.size, purpose: media.purpose });
}

// ======================= Products (skills/vendor-products) =======================


function orderSettlement(o, amountPaise) {
  return settle({ amountPaise, commissionPaise: o.commissionPaise || 0, discountPaise: o.discountPaise || 0, walletPaise: o.walletPaise || 0, commissionBps: o.commissionBps || 0 });
}

const productPopulate = [{ path: 'photos' }, { path: 'category', select: 'name icon' }];

function presentProduct(p, viewerId, profile) {
  const mine = String(p.vendor?._id || p.vendor) === String(viewerId);
  const pr = offerPricing(p.pricePaise, 'fixed', profile);
  const base = {
    _id: p._id,
    title: p.title,
    description: p.description || '',
    unit: p.unit || null,
    category: p.category?.name ? { _id: p.category._id, name: p.category.name, icon: p.category.icon || null } : p.category,
    photos: presentMedia(p.photos),
    stock: p.stock,
    inStock: p.stock > 0,
    maxPerOrder: p.maxPerOrder,
    delivery: p.delivery,
    pickup: p.pickup,
    deliveryChargePaise: p.deliveryChargePaise || 0,
    city: p.city || null,
    status: p.status,
    shop: { name: profile?.shopName || profile?.businessName || null, logoUrl: mediaUrl(profile?.logo?.mimeType ? profile.logo : null) },
    mine,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
  if (mine) {
    return {
      ...base,
      pricePaise: p.pricePaise,
      moderationStatus: p.moderationStatus,
      moderationNote: p.moderationNote || null,
      location: presentLocation(p),
      pricing: { vendorPricePaise: pr.vendorPricePaise, vendorEarningsPaise: pr.vendorEarningsPaise, commissionPercent: pr.commissionBps / 100, commissionPaise: pr.commissionPaise, memberPricePaise: pr.memberPricePaise, memberDiscountPercent: pr.discountBps / 100, discountPaise: pr.discountPaise },
    };
  }
  return { ...base, pricePaise: pr.memberPricePaise, pricing: { memberPricePaise: pr.memberPricePaise, discountAvailable: pr.discountPaise > 0, discountPaise: pr.discountPaise, payableWithDiscountPaise: pr.memberPricePaise - pr.discountPaise } };
}

async function presentProducts(items, viewerId) {
  const ids = [...new Set(items.map((p) => String(p.vendor?._id || p.vendor)))];
  const rows = ids.length ? await VendorProfile.find({ user: { $in: ids } }).select('user shopName businessName logo commissionBps memberDiscountBps').populate('logo').lean() : [];
  const map = new Map(rows.map((r) => [String(r.user), r]));
  return items.map((p) => presentProduct(p, viewerId, map.get(String(p.vendor?._id || p.vendor))));
}

const productBase = {
  title: text(140, 2),
  description: optText(3000),
  photos: z.array(objectId).max(6).optional(),
  pricePaise: z.number().int('Price must be in whole paise').min(100, 'Price must be at least ₹1').max(1_00_00_000_00),
  unit: optText(40),
  stock: z.number().int().min(0).max(100000),
  maxPerOrder: z.number().int().min(1).max(100),
  delivery: z.boolean(),
  pickup: z.boolean(),
  deliveryChargePaise: z.number().int().min(0).max(1_00_000_00),
  status: z.enum(['active', 'paused']),
};
const productCreate = z
  .object({ categoryId: objectId, ...productBase, maxPerOrder: productBase.maxPerOrder.optional(), delivery: productBase.delivery.optional(), pickup: productBase.pickup.optional(), deliveryChargePaise: productBase.deliveryChargePaise.optional(), status: productBase.status.optional() })
  .strict()
  .refine((v) => v.delivery !== false || v.pickup === true, { message: 'Offer delivery, pickup or both', path: ['delivery'] });
const productUpdate = z.object(Object.fromEntries(Object.entries({ categoryId: objectId, ...productBase }).map(([k, v]) => [k, v.optional()]))).strict();
const productQuery = pageQuery
  .extend({
    categoryId: objectId.optional(),
    q: z.string().trim().max(80).optional(),
    city: z.string().trim().max(80).optional(),
    inStock: z.enum(['true', 'false']).optional(),
    lat: z.coerce.number().min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90').optional(),
    lng: z.coerce.number().min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180').optional(),
    radiusKm: z.coerce.number().min(1, 'Radius must be 1 to 100 km').max(100, 'Radius must be 1 to 100 km').optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.lat === undefined) !== (v.lng === undefined)) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Send both lat and lng' });
  });
const orderCreate = z
  .object({
    quantity: z.number().int().min(1).max(100),
    fulfilment: z.enum(['delivery', 'pickup']),
    address: optText(300),
    note: optText(300),
    applyDiscount: z.boolean().optional(),
    useWallet: z.boolean().optional(),
    paymentMethod: z.enum(['cod', 'online']),
  })
  .strict()
  .refine((v) => v.fulfilment !== 'delivery' || (v.address && v.address.length >= 5), { message: 'Enter the delivery address', path: ['address'] });
const orderListQuery = pageQuery.extend({ status: z.enum([...Object.keys(ORDER_TRANSITIONS), 'open']).optional() });
const orderStatusBody = z.object({ status: z.enum(['confirmed', 'packed', 'shipped', 'out_for_delivery', 'ready_for_pickup', 'delivered', 'cancelled']), note: optText(300) }).strict();
const orderCancel = z.object({ reason: optText(300) }).strict();

async function productCategory(categoryId) {
  const c = await ServiceCategory.findOne({ _id: categoryId, kind: 'product', active: true, society: null }).lean();
  if (!c) throw badRequest('Choose a valid product category');
  return c;
}

async function productCategories(_req, res) {
  res.json({ items: await categoriesFor('product', null) });
}

async function browseProducts(req, res) {
  const q = req.valid.query;
  const filter = { moderationStatus: 'approved', status: 'active' };
  if (q.categoryId) filter.category = q.categoryId;
  if (q.inStock === 'true') filter.stock = { $gt: 0 };
  if (q.city) filter.city = new RegExp(`^${escapeRegex(q.city)}`, 'i');
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    filter.$or = [{ title: rx }, { description: rx }];
  }
  if (q.lat !== undefined) {
    const radiusKm = q.radiusKm ?? 10;
    filter.location = { $geoWithin: { $centerSphere: [[q.lng, q.lat], radiusKm / 6371] } };
    const rows = await Product.find(filter).populate(productPopulate).limit(NEAR_ME_SCAN).lean();
    const ranked = rows
      .map((p) => ({ p, d: haversineKm(q.lat, q.lng, p.location.coordinates[1], p.location.coordinates[0]) }))
      .filter((x) => x.d <= radiusKm)
      .sort((a, b) => a.d - b.d || String(b.p._id).localeCompare(String(a.p._id)));
    const pageNo = q.page || 1;
    const limit = q.limit || 20;
    const slice = ranked.slice((pageNo - 1) * limit, pageNo * limit);
    const items = await presentProducts(slice.map((x) => x.p), req.user._id);
    return res.json({ items: items.map((it, i) => ({ ...it, distanceKm: Math.round(slice[i].d * 10) / 10 })), page: pageNo, limit, total: ranked.length, pages: Math.ceil(ranked.length / limit), near: { lat: q.lat, lng: q.lng, radiusKm } });
  }
  const page = await pagedFind(Product, filter, q, { sortable: ['createdAt', 'pricePaise'], populate: productPopulate });
  res.json({ ...page, items: await presentProducts(page.items, req.user._id) });
}

async function myProducts(req, res) {
  const page = await pagedFind(Product, { vendor: req.user._id, moderationStatus: { $ne: 'removed' } }, req.valid.query, { populate: productPopulate });
  res.json({ ...page, items: await presentProducts(page.items, req.user._id) });
}

async function getProduct(req, res) {
  const p = await Product.findById(req.valid.params.id).populate(productPopulate).lean();
  if (!p) throw notFound('Product');
  const mine = String(p.vendor) === String(req.user._id);
  if (mine ? p.moderationStatus === 'removed' : p.moderationStatus !== 'approved' || p.status !== 'active') throw notFound('Product');
  res.json((await presentProducts([p], req.user._id))[0]);
}

async function createProduct(req, res) {
  await assertListingVendor(req.user);
  const { categoryId, photos, ...data } = req.valid.body;
  const live = await Product.countDocuments({ vendor: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (live >= PRODUCT_LIMIT) throw new AppError(409, 'PRODUCT_LIMIT', `You can have up to ${PRODUCT_LIMIT} products. Delete one you no longer sell first.`);
  const category = await productCategory(categoryId);
  const photoIds = await claimMedia(photos, { owner: req.user._id, purpose: 'product', max: 6 });
  const approval = await needsApproval(null);
  const shop = await VendorProfile.findOne({ user: req.user._id }).select('location locationLabel city').lean();
  const p = await Product.create({
    ...data,
    delivery: data.delivery ?? true,
    pickup: data.pickup ?? false,
    category: category._id,
    photos: photoIds,
    vendor: req.user._id,
    city: shop?.city,
    ...locationFields(presentLocation(shop)),
    moderationStatus: approval ? 'pending' : 'approved',
  });
  if (approval) alertModerators(null, p.title);
  const full = await Product.findById(p._id).populate(productPopulate).lean();
  res.status(201).json((await presentProducts([full], req.user._id))[0]);
}

async function updateProduct(req, res) {
  const p = await Product.findOne({ _id: req.valid.params.id, vendor: req.user._id, moderationStatus: { $ne: 'removed' } });
  if (!p) throw notFound('Product');
  const { categoryId, photos, ...data } = req.valid.body;
  const prevCategory = String(p.category);
  if (categoryId) p.category = (await productCategory(categoryId))._id;
  const delivery = data.delivery ?? p.delivery;
  const pickup = data.pickup ?? p.pickup;
  if (!delivery && !pickup) throw badRequest('Offer delivery, pickup or both');
  // Stock, status and price changes don't need a new review; text/photos/category do.
  const reviewKeys = ['title', 'description', 'unit'];
  const contentChanged =
    reviewKeys.some((k) => k in data && (data[k] ?? '') !== (p[k] ?? '')) ||
    (photos && photos.map(String).join() !== p.photos.map(String).join()) ||
    (categoryId && String(categoryId) !== prevCategory);
  Object.assign(p, data);
  if (photos) p.photos = await claimMedia(photos, { owner: req.user._id, purpose: 'product', max: 6 });
  if (contentChanged && (await needsApproval(null))) p.moderationStatus = 'pending';
  await p.save();
  const full = await Product.findById(p._id).populate(productPopulate).lean();
  res.json((await presentProducts([full], req.user._id))[0]);
}

async function deleteProduct(req, res) {
  const r = await Product.updateOne({ _id: req.valid.params.id, vendor: req.user._id, moderationStatus: { $ne: 'removed' } }, { moderationStatus: 'removed', status: 'paused', moderationNote: 'Deleted by vendor' });
  if (!r.matchedCount) throw notFound('Product');
  res.json({ ok: true });
}

// ---------- orders ----------
const ORDER_STATUS_TEXT = {
  placed: 'Order placed',
  confirmed: 'Order confirmed by the shop',
  packed: 'Order packed',
  shipped: 'Order shipped',
  out_for_delivery: 'Out for delivery',
  ready_for_pickup: 'Ready for pickup',
  delivered: 'Delivered',
  cancelled: 'Order cancelled',
};
const orderPopulate = [{ path: 'photo' }, { path: 'delivery.partner', select: 'name phone' }];

function nextOrderStatuses(o) {
  return (ORDER_TRANSITIONS[o.status] || []).filter((s) => {
    if (o.status === 'awaiting_payment') return false;
    if (s === 'placed') return false;
    if (['shipped', 'out_for_delivery'].includes(s)) return o.fulfilment === 'delivery';
    if (s === 'ready_for_pickup') return o.fulfilment === 'pickup';
    return true;
  });
}

/** Delivery partner on an order: name + phone for everyone who sees the order; the fee only for the vendor / platform. */
const deliveryOf = (o, withFee) =>
  o.delivery?.partner
    ? { partner: { _id: o.delivery.partner._id || o.delivery.partner, name: o.delivery.partner.name || null, phone: o.delivery.partner.phone || null }, ...(withFee ? { feePaise: o.delivery.feePaise ?? null, assignedAt: o.delivery.assignedAt || null } : {}), deliveredAt: o.delivery.deliveredAt || null }
    : null;

/** as: 'member' (never vendor price / rates), 'vendor' (own order + settlement), 'platform' (everything). */
function presentOrder(o, as) {
  const base = {
    _id: o._id,
    orderNumber: o.orderNumber,
    product: { _id: o.product?._id || o.product, title: o.title, unit: o.unit || null, photoUrl: mediaUrl(o.photo?.mimeType ? o.photo : null) },
    quantity: o.quantity,
    fulfilment: o.fulfilment,
    address: o.address || null,
    note: o.note || null,
    shopName: o.shopName || null,
    pickupAddress: o.fulfilment === 'pickup' ? o.pickupAddress || null : null,
    paymentMethod: o.paymentMethod,
    status: o.status,
    statusText: o.status === 'awaiting_payment' ? 'Waiting for payment' : ORDER_STATUS_TEXT[o.status],
    timeline: (o.timeline || []).map((t) => ({ status: t.status, note: t.note || null, at: t.at })),
    cancelledBy: o.cancelledBy || null,
    cancelReason: o.cancelReason || null,
    memberUnitPaise: o.memberUnitPaise,
    memberTotalPaise: o.memberTotalPaise,
    discountPaise: o.discountPaise || 0,
    walletPaise: o.walletPaise || 0,
    deliveryChargePaise: o.deliveryChargePaise || 0,
    payablePaise: o.payablePaise,
    payment: { status: o.payment?.status || 'unpaid', method: o.payment?.method || null, amountPaise: o.payment?.amountPaise ?? null, paidAt: o.payment?.paidAt || null, refundedAt: o.payment?.refundedAt || null },
    delivery: deliveryOf(o, false),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
  if (as === 'member') {
    return { ...base, actions: [...(MEMBER_CANCELLABLE.includes(o.status) ? ['cancel'] : []), ...(o.status === 'awaiting_payment' && o.payment?.status === 'unpaid' ? ['pay'] : [])] };
  }
  const settlement = o.payment?.status && o.payment.status !== 'unpaid' ? settlementOf(o.payment) : null;
  const vendorView = {
    ...base,
    customer: { name: o.customerName || o.customer?.name || null, phone: o.customerPhone || null },
    vendorUnitPaise: o.vendorUnitPaise,
    vendorTotalPaise: o.vendorTotalPaise,
    commissionPercent: (o.commissionBps || 0) / 100,
    commissionPaise: o.commissionPaise,
    // payable − (commission − discount − wallet): the vendor's share whatever the pricing model of the order.
    yourEarningsPaise: o.payablePaise - ((o.commissionPaise || 0) - (o.discountPaise || 0) - (o.walletPaise || 0)),
    settlement,
    delivery: deliveryOf(o, true),
    nextStatuses: as === 'vendor' ? nextOrderStatuses(o).filter((st) => !(st === 'delivered' && o.delivery?.partner)) : [],
    canAssign: o.fulfilment === 'delivery' && ['placed', 'confirmed', 'packed', 'shipped', 'out_for_delivery'].includes(o.status),
  };
  if (as === 'vendor') return vendorView;
  // Master Admin sees masked customer phones, like everywhere else on the platform.
  return { ...vendorView, customer: { ...vendorView.customer, phone: o.customerPhone ? maskPhone(o.customerPhone) : null }, address: o.address ? `${o.address.slice(0, 12)}…` : null, vendor: { _id: o.vendor?._id || o.vendor, name: o.vendor?.name || null } };
}

async function placeProductOrder(req, res) {
  if (req.user.accountType === 'vendor') throw forbidden('Vendor accounts cannot place orders. Use a member account to buy.', 'MEMBER_ONLY');
  const b = req.valid.body;
  const product = await Product.findOne({ _id: req.valid.params.id, moderationStatus: 'approved', status: 'active' }).populate('photos').lean();
  if (!product) throw notFound('Product');
  if (String(product.vendor) === String(req.user._id)) throw badRequest('You cannot order your own product');
  if (b.fulfilment === 'delivery' && !product.delivery) throw badRequest('This product is available for pickup only.');
  if (b.fulfilment === 'pickup' && !product.pickup) throw badRequest('This product is available for delivery only.');
  if (b.quantity > product.maxPerOrder) throw badRequest(`You can order up to ${product.maxPerOrder} at a time.`);
  if (!/^[6-9]\d{9}$/.test(req.user.phone || '')) throw badRequest('Add your mobile number to your profile so the shop can reach you.', 'PHONE_REQUIRED');
  const profile = await VendorProfile.findOne({ user: product.vendor }).select('shopName businessName commissionBps memberDiscountBps locationLabel address').lean();
  const pr = offerPricing(product.pricePaise, 'fixed', profile);
  if (b.applyDiscount && !(pr.discountPaise > 0)) throw conflict('This shop has no member discount right now.', 'NO_DISCOUNT');
  const qty = b.quantity;
  const deliveryChargePaise = b.fulfilment === 'delivery' ? product.deliveryChargePaise || 0 : 0;
  const discountUnitPaise = b.applyDiscount ? pr.discountPaise : 0;
  const snap = {
    vendorUnitPaise: pr.vendorPricePaise,
    commissionBps: pr.commissionBps,
    commissionUnitPaise: pr.commissionPaise,
    memberUnitPaise: pr.memberPricePaise,
    discountBps: b.applyDiscount ? pr.discountBps : 0,
    discountUnitPaise,
    vendorTotalPaise: pr.vendorPricePaise * qty,
    commissionPaise: pr.commissionPaise * qty,
    memberTotalPaise: pr.memberPricePaise * qty,
    discountPaise: discountUnitPaise * qty,
    deliveryChargePaise,
  };
  snap.payablePaise = snap.memberTotalPaise - snap.discountPaise + deliveryChargePaise;
  // Member wallet: worked out first (nothing taken yet), so a payment that can't happen fails before any change.
  let paymentMethod = b.paymentMethod;
  if (b.useWallet) {
    const bal = (await User.findById(req.user._id).select('walletPaise').lean())?.walletPaise || 0;
    if (!(bal > 0)) throw conflict('Your wallet is empty.', 'WALLET_EMPTY');
    const after = snap.payablePaise - Math.min(bal, snap.payablePaise);
    if (after === 0) paymentMethod = 'cod'; // fully paid by the wallet: nothing to pay online or on delivery
    else if (paymentMethod === 'online' && after < 100) throw badRequest('After the wallet less than ₹1 is left to pay — choose pay on delivery.');
  }
  let splits = [];
  if (paymentMethod === 'online') {
    assertGatewayReady();
    await vendorSplit(product.vendor, 1); // seller can take online payments (amount set below, after the wallet)
  }
  // Reserve stock atomically.
  const reserved = await Product.findOneAndUpdate({ _id: product._id, stock: { $gte: qty }, status: 'active', moderationStatus: 'approved' }, { $inc: { stock: -qty } });
  if (!reserved) {
    const cur = await Product.findById(product._id).select('stock').lean();
    throw conflict(cur?.stock > 0 ? `Only ${cur.stock} left in stock.` : 'This product is out of stock.', 'OUT_OF_STOCK');
  }
  let w = NO_WALLET;
  let order;
  try {
    if (b.useWallet) {
      w = await takeWallet(req.user, snap.payablePaise);
      snap.walletPaise = w.usedPaise;
      snap.walletLapsedPaise = w.lapsedPaise;
      snap.payablePaise -= w.usedPaise;
      if (snap.payablePaise === 0) paymentMethod = 'cod';
      else if (paymentMethod === 'online' && snap.payablePaise < 100) throw badRequest('After the wallet less than ₹1 is left to pay — choose pay on delivery.');
    }
    if (paymentMethod === 'online') splits = await vendorSplit(product.vendor, vendorSplitAmount(orderSettlement(snap, snap.payablePaise), snap.payablePaise));
    const seq = await nextSequence('product-order');
    const now = new Date();
    const status = paymentMethod === 'online' ? 'awaiting_payment' : 'placed';
    order = await ProductOrder.create({
      orderNumber: `NV${String(seq).padStart(7, '0')}`,
      product: product._id,
      vendor: product.vendor,
      customer: req.user._id,
      title: product.title,
      unit: product.unit,
      photo: product.photos?.[0]?._id,
      quantity: qty,
      ...snap,
      fulfilment: b.fulfilment,
      address: b.fulfilment === 'delivery' ? b.address : undefined,
      customerName: req.user.name,
      customerPhone: req.user.phone,
      note: b.note,
      shopName: profile?.shopName || profile?.businessName,
      pickupAddress: profile?.address || profile?.locationLabel,
      paymentMethod,
      status,
      timeline: [{ status, note: status !== 'placed' ? 'Waiting for online payment' : snap.payablePaise === 0 ? 'Paid with wallet' : 'Pay on delivery', by: req.user._id, at: now }],
    });
  } catch (err) {
    await Product.updateOne({ _id: product._id }, { $inc: { stock: qty } });
    await giveWalletBack(req.user._id, w);
    throw err;
  }
  await recordWalletUse(req.user._id, 'order', order._id, w, `Order ${order.orderNumber}`);
  let checkout = null;
  if (paymentMethod === 'online') {
    try {
      const go = await startGatewayCheckout({ kind: 'order', ref: order._id, user: req.user, amountPaise: order.payablePaise, splits, note: `Order ${order.orderNumber}` });
      await ProductOrder.updateOne({ _id: order._id }, { 'payment.providerOrderId': go.orderId });
      checkout = presentCheckout(go);
    } catch (err) {
      await cancelOrderInternal(order._id, 'system', 'Online payment could not be started');
      throw err;
    }
  } else {
    notifyUsers([order.vendor], { type: 'order', title: 'New order', body: `${order.quantity} × ${order.title} · ${order.orderNumber} · pay on ${order.fulfilment}`, route: 'VendorOrders', id: String(order._id) }).catch(() => {});
  }
  const full = await ProductOrder.findById(order._id).populate(orderPopulate).lean();
  res.status(201).json({ order: presentOrder(full, 'member'), checkout });
}

/** Cancel + restore stock once + refund an online payment. Returns the order or null if not cancellable. */
async function cancelOrderInternal(orderId, by, reason, extraFilter = {}) {
  const now = new Date();
  const o = await ProductOrder.findOneAndUpdate(
    { _id: orderId, status: { $nin: ['cancelled', 'delivered', 'shipped', 'out_for_delivery', 'ready_for_pickup'] }, ...extraFilter },
    { $set: { status: 'cancelled', cancelledBy: by, cancelReason: reason }, $push: { timeline: { status: 'cancelled', note: reason, at: now } } },
    { returnDocument: 'after' },
  );
  if (!o) return null;
  await refundWallet('order', o._id);
  const r = await ProductOrder.updateOne({ _id: o._id, stockRestored: { $ne: true } }, { stockRestored: true });
  if (r.modifiedCount) await Product.updateOne({ _id: o.product }, { $inc: { stock: o.quantity } });
  if (o.payment?.status === 'paid' && o.payment.method === 'online') {
    await ProductOrder.updateOne({ _id: o._id }, { 'payment.status': 'refund_pending' });
    const go = await GatewayOrder.findOne({ orderId: o.payment.providerOrderId });
    await refundGatewayOrder(go, o.payment.amountPaise, `Order ${o.orderNumber} cancelled`, 'cancel').catch((err) => logger.error({ order: o.orderNumber, err: err.message }, 'Order refund failed — retry from Master Admin'));
  }
  return ProductOrder.findById(o._id).populate(orderPopulate).lean();
}

/** The scheduler cancels online orders that were not paid in time (asks Cashfree first). */
async function expireOrderCheckout(orderRef) {
  await cancelOrderInternal(orderRef, 'system', `Payment not completed within ${CHECKOUT_MINUTES} minutes`, { status: 'awaiting_payment' });
}

async function expireUnpaidOrders(now = new Date()) {
  const stale = await ProductOrder.find({ status: 'awaiting_payment', createdAt: { $lt: new Date(now.getTime() - CHECKOUT_MINUTES * 60000) } }).select('_id payment').limit(50).lean();
  for (const o of stale) {
    if (o.payment?.providerOrderId && gatewayReady()) {
      await syncGatewayOrder(o.payment.providerOrderId, 'job').catch((err) => logger.warn({ err: err.message }, 'Order payment sync failed'));
    }
    const cancelled = await cancelOrderInternal(o._id, 'system', `Payment not completed within ${CHECKOUT_MINUTES} minutes`, { status: 'awaiting_payment' });
    if (cancelled) notifyUsers([cancelled.customer], { type: 'order', title: 'Order cancelled', body: `${cancelled.orderNumber}: the online payment was not completed.`, route: 'MyOrders', id: String(cancelled._id) }).catch(() => {});
  }
}

async function myProductOrders(req, res) {
  const filter = { customer: req.user._id };
  const s = req.valid.query.status;
  if (s === 'open') filter.status = { $nin: ['delivered', 'cancelled'] };
  else if (s) filter.status = s;
  const page = await pagedFind(ProductOrder, filter, req.valid.query, { populate: orderPopulate });
  res.json({ ...page, items: page.items.map((o) => presentOrder(o, 'member')) });
}

async function getMyProductOrder(req, res) {
  const o = await ProductOrder.findOne({ _id: req.valid.params.id, customer: req.user._id }).populate(orderPopulate).lean();
  if (!o) throw notFound('Order');
  res.json(presentOrder(o, 'member'));
}

async function cancelMyProductOrder(req, res) {
  const cur = await ProductOrder.findOne({ _id: req.valid.params.id, customer: req.user._id }).select('status').lean();
  if (!cur) throw notFound('Order');
  if (!MEMBER_CANCELLABLE.includes(cur.status)) throw conflict('This order can no longer be cancelled — it is already packed or on its way.', 'INVALID_TRANSITION');
  const reason = req.valid.body.reason || 'Cancelled by member';
  const o = await cancelOrderInternal(cur._id, 'member', reason, { customer: req.user._id, status: { $in: MEMBER_CANCELLABLE } });
  if (!o) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
  notifyUsers([o.vendor], { type: 'order', title: 'Order cancelled by member', body: `${o.orderNumber}: ${reason}`, route: 'VendorOrders', id: String(o._id) }).catch(() => {});
  res.json(presentOrder(o, 'member'));
}

async function payProductOrder(req, res) {
  const o = await ProductOrder.findOne({ _id: req.valid.params.id, customer: req.user._id }).lean();
  if (!o) throw notFound('Order');
  if (o.paymentMethod !== 'online' || o.status !== 'awaiting_payment' || o.payment?.status !== 'unpaid') throw conflict('This order does not need an online payment.', 'INVALID_TRANSITION');
  const splits = await vendorSplit(o.vendor, vendorSplitAmount(orderSettlement(o, o.payablePaise), o.payablePaise));
  const go = await startGatewayCheckout({ kind: 'order', ref: o._id, user: req.user, amountPaise: o.payablePaise, splits, note: `Order ${o.orderNumber}` });
  await ProductOrder.updateOne({ _id: o._id, 'payment.status': 'unpaid' }, { 'payment.providerOrderId': go.orderId });
  res.status(201).json(presentCheckout(go));
}

async function vendorOrders(req, res) {
  const filter = { vendor: req.user._id, status: { $ne: 'awaiting_payment' } };
  const s = req.valid.query.status;
  if (s === 'open') filter.status = { $nin: ['delivered', 'cancelled', 'awaiting_payment'] };
  else if (s) filter.status = s === 'awaiting_payment' ? '__none__' : s;
  const [page, counts] = await Promise.all([
    pagedFind(ProductOrder, filter, req.valid.query, { populate: orderPopulate }),
    ProductOrder.aggregate([{ $match: { vendor: req.user._id, status: { $ne: 'awaiting_payment' } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  res.json({ ...page, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])), items: page.items.map((o) => presentOrder(o, 'vendor')) });
}

async function vendorOrder(req, res) {
  const o = await ProductOrder.findOne({ _id: req.valid.params.id, vendor: req.user._id, status: { $ne: 'awaiting_payment' } }).populate(orderPopulate).lean();
  if (!o) throw notFound('Order');
  res.json(presentOrder(o, 'vendor'));
}

async function vendorOrderAction(req, res) {
  const { status: to, note } = req.valid.body;
  const cur = await ProductOrder.findOne({ _id: req.valid.params.id, vendor: req.user._id, status: { $ne: 'awaiting_payment' } }).lean();
  if (!cur) throw notFound('Order');
  if (!nextOrderStatuses(cur).includes(to)) throw conflict(`An order that is "${ORDER_STATUS_TEXT[cur.status] || cur.status}" can't move to "${ORDER_STATUS_TEXT[to]}".`, 'INVALID_TRANSITION');
  // A delivery partner completes it with the customer's code (skills/delivery-partners); unassign to deliver yourself.
  if (to === 'delivered' && cur.delivery?.partner) throw conflict('A delivery partner is carrying this order. They complete it with the customer’s code — or unassign them to mark it delivered yourself.', 'PARTNER_ASSIGNED');
  if (to === 'cancelled') {
    if (!note || note.length < 3) throw badRequest('Tell the member why you are cancelling.');
    const o = await cancelOrderInternal(cur._id, 'vendor', note, { vendor: req.user._id, status: cur.status });
    if (!o) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
    await audit(req, { action: 'vendor.order_cancelled', targetType: 'ProductOrder', targetId: o._id, summary: `${o.orderNumber}: ${note}` });
    notifyUsers([o.customer], { type: 'order', title: 'Order cancelled by the shop', body: `${o.orderNumber}: ${note}${o.payment?.status === 'refund_pending' ? ' · refund started' : ''}`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
    return res.json(presentOrder(o, 'vendor'));
  }
  const now = new Date();
  const $set = { status: to };
  if (to === 'delivered' && cur.paymentMethod === 'cod' && cur.payment?.status === 'unpaid') {
    // Pay on delivery: the shop collected the payable amount in cash.
    $set.payment = await withSubAdminShare(cur.vendor, { status: 'paid', method: 'cash', paidAt: now, ...orderSettlement(cur, cur.payablePaise) });
  }
  const o = await ProductOrder.findOneAndUpdate({ _id: cur._id, vendor: req.user._id, status: cur.status }, { $set, $push: { timeline: { status: to, note, by: req.user._id, at: now } } }, { returnDocument: 'after' }).populate(orderPopulate);
  if (!o) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
  notifyUsers([o.customer], { type: 'order', title: ORDER_STATUS_TEXT[to], body: `${o.orderNumber} · ${o.title}${note ? ` — ${note}` : ''}`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
  res.json(presentOrder(o.toObject(), 'vendor'));
}

async function listProductOrdersPlatform(req, res) {
  const filter = {};
  if (isObjectId(req.query.vendorId)) filter.vendor = new mongoose.Types.ObjectId(req.query.vendorId);
  if (Object.keys(ORDER_TRANSITIONS).includes(req.query.status)) filter.status = req.query.status;
  if (['unpaid', 'paid', 'refund_pending', 'refunded'].includes(req.query.payment)) filter['payment.status'] = req.query.payment;
  const [page, totals] = await Promise.all([
    pagedFind(ProductOrder, filter, req.valid.query, { populate: [...orderPopulate, { path: 'vendor', select: 'name' }] }),
    ProductOrder.aggregate([{ $match: { ...filter, 'payment.status': 'paid' } }, { $group: SETTLEMENT_GROUP }]),
  ]);
  res.json({ ...page, totals: presentSettlement(totals[0]), items: page.items.map((o) => presentOrder(o, 'platform')) });
}

/** Master Admin retries a refund that failed to start (e.g. gateway was down). */
async function platformRetryOrderRefund(req, res) {
  const o = await ProductOrder.findById(req.valid.params.id).lean();
  if (!o) throw notFound('Order');
  if (o.payment?.status !== 'refund_pending' || o.payment.method !== 'online') throw conflict('This order has no pending online refund.', 'INVALID_TRANSITION');
  const go = await GatewayOrder.findOne({ orderId: o.payment.providerOrderId });
  if (go?.refunds?.some((r) => r.purpose === 'cancel' && ['REQUESTED', 'PENDING'].includes(r.status))) {
    for (const r of go.refunds) if (r.purpose === 'cancel' && r.status === 'PENDING') await refundStatusFromProvider(go, r.refundId);
  } else {
    await refundGatewayOrder(go, o.payment.amountPaise, `Order ${o.orderNumber} cancelled`, 'cancel');
  }
  await audit(req, { action: 'platform.order_refund_retry', targetType: 'ProductOrder', targetId: o._id, summary: o.orderNumber });
  const fresh = await ProductOrder.findById(o._id).populate([...orderPopulate, { path: 'vendor', select: 'name' }]).lean();
  res.json(presentOrder(fresh, 'platform'));
}

async function refundStatusFromProvider(go, refundId) {
  const r = await cfCall('GET', `/orders/${encodeURIComponent(go.orderId)}/refunds/${encodeURIComponent(refundId)}`).catch(() => null);
  if (r?.refund_status) await applyGatewayRefund(go.orderId, refundId, r.refund_status);
}

listingsRouter.use(['/products', '/product-orders', '/payments/checkout'], authenticate);
listingsRouter.get('/products/categories', productCategories);
listingsRouter.get('/products', validate({ query: productQuery }), browseProducts);
listingsRouter.get('/products/mine', page$1, myProducts);
listingsRouter.post('/products', validate({ body: productCreate }), createProduct);
listingsRouter.get('/products/:id', id$1, getProduct);
listingsRouter.patch('/products/:id', id$1, validate({ body: productUpdate }), updateProduct);
listingsRouter.delete('/products/:id', id$1, deleteProduct);
listingsRouter.post('/products/:id/report', id$1, validate({ body: reportCreate }), reportListing('product'));
listingsRouter.post('/products/:id/orders', id$1, validate({ body: orderCreate }), placeProductOrder);
listingsRouter.get('/product-orders', validate({ query: orderListQuery }), myProductOrders);
listingsRouter.get('/product-orders/:id', id$1, getMyProductOrder);
listingsRouter.post('/product-orders/:id/cancel', id$1, validate({ body: orderCancel }), cancelMyProductOrder);
listingsRouter.post('/product-orders/:id/pay', id$1, payProductOrder);
listingsRouter.post('/service-bookings/:id/pay', id$1, payServiceBooking);
listingsRouter.get('/payments/checkout/:orderId', checkoutStatus);
listingsRouter.post('/payments/checkout/:orderId/refresh', refreshCheckout);
vendorRouter.get('/orders', validate({ query: orderListQuery }), vendorOrders);
vendorRouter.get('/orders/:id', id$1, vendorOrder);
vendorRouter.post('/orders/:id/status', id$1, validate({ body: orderStatusBody }), vendorOrderAction);
vendorRouter.post('/payout/refresh', vendorRefreshPayout);
residentRouter.post('/bookings/:id/pay', id$1, payFacilityBooking);

const sid$1 = (req) => req.societyId;

// ======================= Overview =======================
async function overview$1(req, res) {
  const s = sid$1(req);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [flats, buildings, residents, pendingMembers, complaintsByStatus, dues, collectedThisMonth, pendingBookings, openServiceRequests, pendingListings, openReports, balance, recentComplaints] = await Promise.all([
    Flat.countDocuments({ society: s, active: true }),
    Building.countDocuments({ society: s, active: true }),
    SocietyMembership.countDocuments({ society: s, status: 'approved' }),
    SocietyMembership.countDocuments({ society: s, status: 'pending' }),
    Complaint.aggregate([{ $match: { society: s } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    MaintenanceInvoice.aggregate([
      { $match: { society: s, active: true, status: { $in: ['unpaid', 'partially_paid'] } } },
      { $group: { _id: null, due: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', now] }, { $subtract: ['$totalPaise', '$paidPaise'] }, 0] } }, n: { $sum: 1 } } },
    ]),
    ledgerTotals(s, { from: monthStart }),
    FacilityBooking.countDocuments({ society: s, status: 'pending' }),
    ServiceRequest.countDocuments({ society: s, status: { $in: ['requested', 'accepted', 'scheduled'] } }),
    pendingListingCount({ society: s }),
    ContentReport.countDocuments({ society: s, status: 'open' }),
    ledgerTotals(s),
    Complaint.find({ society: s }).sort({ createdAt: -1 }).limit(5).select('ticketNumber title status priority createdAt').lean(),
  ]);
  // Six-month billed vs collected trend, computed from real invoices.
  const periods = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const trendRows = await MaintenanceInvoice.aggregate([
    { $match: { society: s, active: true, period: { $in: periods } } },
    { $group: { _id: '$period', billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' } } },
  ]);
  const trendMap = Object.fromEntries(trendRows.map((r) => [r._id, r]));
  const logo = req.society.logo ? await UploadedMedia.findById(req.society.logo).lean() : null;
  res.json({
    society: { ...pick(req.society, ['_id', 'name', 'code', 'city', 'status']), logoUrl: mediaUrl(logo) },
    role: req.staff.role,
    counts: { flats, buildings, residents, pendingMembers, pendingBookings, openServiceRequests, pendingListings, openReports },
    complaints: Object.fromEntries(complaintsByStatus.map((c) => [c._id, c.n])),
    finance: {
      outstandingPaise: dues[0]?.due || 0,
      overduePaise: dues[0]?.overdue || 0,
      openInvoices: dues[0]?.n || 0,
      collectedThisMonthPaise: collectedThisMonth.byType.maintenance_collection || 0,
      balancePaise: balance.netPaise,
    },
    trend: periods.map((p) => ({ period: p, billedPaise: trendMap[p]?.billed || 0, collectedPaise: trendMap[p]?.collected || 0 })),
    recentComplaints,
  });
}

// ======================= Profile & settings =======================
/** Society profile with logo { _id, url } | null and location { lat, lng, label } | null. */
const presentSocietyProfile = (s) => ({ ...s, logo: logoOut(s.logo), location: presentLocation(s), locationLabel: undefined });

async function getProfile(req, res) {
  const s = await Society.findById(sid$1(req)).populate('logo').lean();
  res.json(presentSocietyProfile(s));
}

async function updateProfile(req, res) {
  const { settings, location, logoId, ...data } = req.valid.body;
  const $set = { ...data };
  const $unset = {};
  if (settings) for (const [k, v] of Object.entries(settings)) $set[`settings.${k}`] = v;
  if (location !== undefined) {
    const ops = locationOps(location);
    Object.assign($set, ops.$set || {});
    Object.assign($unset, ops.$unset || {});
  }
  if (logoId === null) $unset.logo = 1;
  else if (logoId) [$set.logo] = await claimMedia([logoId], { owner: req.user._id, purpose: 'society_logo', max: 1 });
  const update = { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) };
  const s = Object.keys(update).length
    ? await Society.findByIdAndUpdate(sid$1(req), update, { returnDocument: 'after', runValidators: true }).populate('logo').lean()
    : await Society.findById(sid$1(req)).populate('logo').lean();
  if ($set.logo) await UploadedMedia.updateOne({ _id: $set.logo }, { society: s._id, attachedTo: `Society:${s._id}` });
  const { logoId: _l, ...changes } = req.valid.body;
  if (Object.keys(changes).length) await audit(req, { action: 'society.profile_updated', targetType: 'Society', targetId: s._id, changes });
  if (logoId !== undefined) await audit(req, { action: 'society.logo_updated', targetType: 'Society', targetId: s._id, summary: logoId ? 'Logo uploaded' : 'Logo removed' });
  res.json(presentSocietyProfile(s));
}

async function updateBilling(req, res) {
  const update = Object.fromEntries(Object.entries(req.valid.body).map(([k, v]) => [`billing.${k}`, v]));
  const s = await Society.findByIdAndUpdate(sid$1(req), update, { returnDocument: 'after', runValidators: true }).lean();
  await audit(req, { action: 'society.billing_updated', targetType: 'Society', targetId: s._id, changes: req.valid.body });
  res.json(s.billing);
}

// ======================= Buildings & flats =======================
async function listBuildings(req, res) {
  const buildings = await Building.find({ society: sid$1(req) }).sort({ name: 1 }).lean();
  const counts = await Flat.aggregate([{ $match: { society: sid$1(req) } }, { $group: { _id: '$building', n: { $sum: 1 } } }]);
  const map = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));
  res.json({ items: buildings.map((b) => ({ ...b, flatCount: map[String(b._id)] || 0 })) });
}

async function createBuilding(req, res) {
  const b = await Building.create({ ...req.valid.body, society: sid$1(req) });
  await audit(req, { action: 'building.created', targetType: 'Building', targetId: b._id, summary: b.name });
  res.status(201).json(b);
}

async function updateBuilding(req, res) {
  const b = await Building.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, req.valid.body, { returnDocument: 'after', runValidators: true });
  if (!b) throw notFound('Building');
  await audit(req, { action: 'building.updated', targetType: 'Building', targetId: b._id, changes: req.valid.body });
  res.json(b);
}

async function listFlats(req, res) {
  const q = req.valid.query;
  const filter = { society: sid$1(req) };
  if (req.query.buildingId && mongoose.isValidObjectId(req.query.buildingId)) filter.building = req.query.buildingId;
  if (q.q) filter.number = new RegExp(escapeRegex(q.q.toUpperCase()));
  const page = await pagedFind(Flat, filter, { ...q, sort: q.sort || 'number', limit: q.limit || 50 }, { sortable: ['number', 'floor', 'createdAt'], defaultSort: 'number', populate: { path: 'building', select: 'name' } });
  const residents = await SocietyMembership.find({ society: sid$1(req), flat: { $in: page.items.map((f) => f._id) }, status: 'approved' }).populate('user', 'name phone').lean();
  const byFlat = {};
  for (const m of residents) (byFlat[String(m.flat)] ||= []).push({ _id: m.user?._id, name: m.user?.name, phone: m.user?.phone, residentType: m.residentType });
  res.json({ ...page, items: page.items.map((f) => ({ ...f, residents: byFlat[String(f._id)] || [] })) });
}

async function ownBuilding(req, buildingId) {
  const b = await Building.findOne({ _id: buildingId, society: sid$1(req) }).lean();
  if (!b) throw badRequest('Unknown building');
  return b;
}

async function createFlat(req, res) {
  const { buildingId, ...data } = req.valid.body;
  await ownBuilding(req, buildingId);
  const f = await Flat.create({ ...data, maintenanceAmountPaise: data.maintenanceAmountPaise ?? undefined, building: buildingId, society: sid$1(req) });
  await audit(req, { action: 'flat.created', targetType: 'Flat', targetId: f._id, summary: f.number });
  res.status(201).json(f);
}

async function updateFlat(req, res) {
  const { buildingId, ...data } = req.valid.body;
  if (buildingId) await ownBuilding(req, buildingId);
  const update = { ...data, ...(buildingId && { building: buildingId }) };
  const unset = data.maintenanceAmountPaise === null ? { $unset: { maintenanceAmountPaise: 1 } } : {};
  if (data.maintenanceAmountPaise === null) delete update.maintenanceAmountPaise;
  const f = await Flat.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, { $set: update, ...unset }, { returnDocument: 'after', runValidators: true });
  if (!f) throw notFound('Flat');
  await audit(req, { action: 'flat.updated', targetType: 'Flat', targetId: f._id, changes: req.valid.body });
  res.json(f);
}

async function bulkCreateFlats(req, res) {
  const { buildingId, fromFloor, toFloor, unitsPerFloor, pattern, areaSqft, category } = req.valid.body;
  if (toFloor < fromFloor) throw badRequest('toFloor must be ≥ fromFloor');
  if ((toFloor - fromFloor + 1) * unitsPerFloor > 2000) throw badRequest('At most 2000 flats per batch');
  const b = await ownBuilding(req, buildingId);
  const prefix = b.name.replace(/^(block|tower|wing)\s*/i, '').replace(/\s+/g, '').toUpperCase().slice(0, 6);
  const docs = [];
  for (let floor = fromFloor; floor <= toFloor; floor += 1) {
    for (let u = 1; u <= unitsPerFloor; u += 1) {
      const unit = String(u).padStart(2, '0');
      const fl = floor === 0 ? 'G' : String(floor);
      const number = pattern.replace('{building}', prefix).replace('{floor}', fl).replace('{unit}', unit);
      docs.push({ society: sid$1(req), building: b._id, number, floor, areaSqft, category });
    }
  }
  let created = 0;
  try {
    const r = await Flat.insertMany(docs, { ordered: false });
    created = r.length;
  } catch (err) {
    created = err.insertedDocs?.length ?? err.result?.insertedCount ?? 0;
    if (err.code !== 11000 && !err.writeErrors) throw err;
  }
  await audit(req, { action: 'flat.bulk_created', targetType: 'Building', targetId: b._id, summary: `${created} flats created` });
  res.status(201).json({ requested: docs.length, created, skippedExisting: docs.length - created });
}

// ======================= Memberships =======================
async function listMemberships(req, res) {
  const q = req.valid.query;
  const filter = { society: sid$1(req), status: q.status || 'pending' };
  if (q.q) {
    // Search before paginating so totals stay correct.
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const [users, flats] = await Promise.all([
      User.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(500).lean(),
      Flat.find({ society: sid$1(req), number: rx }).select('_id').lean(),
    ]);
    filter.$or = [{ user: { $in: users.map((u) => u._id) } }, { flat: { $in: flats.map((f) => f._id) } }];
  }
  res.json(
    await pagedFind(SocietyMembership, filter, q, {
      populate: [{ path: 'user', select: 'name phone email' }, { path: 'building', select: 'name' }, { path: 'flat', select: 'number floor' }],
    }),
  );
}

async function ownMembership(req) {
  const m = await SocietyMembership.findOne({ _id: req.valid.params.id, society: sid$1(req) }).populate('flat', 'number').populate('building', 'name');
  if (!m) throw notFound('Membership');
  return m;
}

const decideMembership = (action) => async (req, res) => {
  const m = await ownMembership(req);
  const reason = req.valid.body?.reason;
  const allowed = { approve: ['pending', 'suspended'], reject: ['pending'], suspend: ['approved'], remove: ['approved', 'suspended'] }[action];
  if (!allowed.includes(m.status)) throw badRequest(`Cannot ${action} a ${m.status} membership`);
  if (['reject', 'suspend', 'remove'].includes(action) && !reason) throw badRequest('Please provide a reason');
  const previous = m.status;
  m.status = { approve: 'approved', reject: 'rejected', suspend: 'suspended', remove: 'cancelled' }[action];
  m.live = ['approved', 'suspended', 'pending'].includes(m.status);
  m.decisionReason = reason;
  m.decidedBy = req.user._id;
  m.decidedAt = new Date();
  await m.save();
  if (action === 'approve' && previous === 'pending') {
    await PropertyOccupancy.create({ society: sid$1(req), flat: m.flat._id, user: m.user, membership: m._id, kind: m.residentType });
    await Flat.updateOne({ _id: m.flat._id, occupancy: 'vacant' }, { occupancy: m.residentType === 'tenant' ? 'rented' : 'owner_occupied' });
    await creditJoiningBonus(m.user, sid$1(req)).catch((err) => logger.error({ err: err.message, user: String(m.user) }, 'Joining bonus failed'));
  }
  if (action === 'remove') await PropertyOccupancy.updateMany({ membership: m._id, active: true }, { active: false, endDate: new Date() });
  await audit(req, { action: `membership.${action}`, targetType: 'SocietyMembership', targetId: m._id, summary: `${m.building?.name} ${m.flat?.number}: ${previous} → ${m.status}${reason ? ` (${reason})` : ''}` });
  const titles = { approve: 'Membership approved 🎉', reject: 'Membership request declined', suspend: 'Membership suspended', remove: 'Membership ended' };
  notifyUsers([m.user], { society: sid$1(req), type: 'membership', title: titles[action], body: action === 'approve' ? `Welcome to ${req.society.name}! You now have full access.` : reason, route: 'Home' }).catch(() => {});
  res.json({ _id: m._id, status: m.status });
};

// ---------- society manages its residents' accounts (SocialPanel → Residents) ----------
const memberDetailsBody = z
  .object({ name: text(120, 2).optional(), email: email.optional(), phone: phone.optional(), residentType: z.enum(['owner', 'tenant', 'family']).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Change at least one field');
const memberPasswordBody = z.object({ password: z.string().min(10, 'Password must be at least 10 characters').max(200), reason: text(500, 3) }).strict();

/**
 * A resident whose account this society may manage: a live membership HERE (pending / approved / suspended), an
 * ordinary member account — never a vendor, a NIVASA admin or anyone on any society's staff (they manage themselves).
 */
async function societyManagedMember(req, { withPassword = false } = {}) {
  const m = await ownMembership(req);
  if (!['pending', 'approved', 'suspended'].includes(m.status)) throw conflict('This person is no longer a resident of your society.', 'NOT_A_RESIDENT');
  const user = await User.findById(m.user).select(withPassword ? '+passwordHash' : '');
  if (!user) throw notFound('Resident');
  if (user.platformRole !== 'user' || user.accountType === 'vendor') throw forbidden('This account is managed by NIVASA, not by the society.', 'NOT_SOCIETY_MANAGED');
  if (await SocietyStaff.exists({ user: user._id })) throw forbidden('This resident is also society staff. Staff change their own details and password.', 'STAFF_ACCOUNT');
  return { m, user };
}

/** Full resident record for the society: account, this membership, their other flats here, and activity counts. */
async function getMembershipDetail(req, res) {
  const m = await SocietyMembership.findOne({ _id: req.valid.params.id, society: sid$1(req) })
    .populate('building', 'name')
    .populate('flat', 'number floor')
    .populate('decidedBy', 'name')
    .lean();
  if (!m) throw notFound('Membership');
  const [user, others, staff, complaints, openInvoices] = await Promise.all([
    User.findById(m.user).select('name phone email city status accountType platformRole createdAt lastLoginAt passwordChangedAt').lean(),
    SocietyMembership.find({ society: sid$1(req), user: m.user, _id: { $ne: m._id } }).populate('building', 'name').populate('flat', 'number').select('building flat residentType status createdAt').lean(),
    SocietyStaff.exists({ user: m.user }),
    Complaint.countDocuments({ society: sid$1(req), raisedBy: m.user }),
    MaintenanceInvoice.aggregate([{ $match: { society: sid$1(req), flat: m.flat?._id, active: true, status: { $in: ['unpaid', 'partially_paid'] } } }, { $group: { _id: null, n: { $sum: 1 }, due: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } } } }]),
  ]);
  const managed = Boolean(user) && user.platformRole === 'user' && user.accountType !== 'vendor' && !staff && ['pending', 'approved', 'suspended'].includes(m.status);
  res.json({
    membership: { _id: m._id, status: m.status, residentType: m.residentType, building: m.building, flat: m.flat, note: m.note || null, decisionReason: m.decisionReason || null, decidedBy: m.decidedBy?.name || null, decidedAt: m.decidedAt || null, createdAt: m.createdAt },
    user: user ? { _id: user._id, name: user.name || null, phone: user.phone || null, email: user.email || null, city: user.city || null, status: user.status, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt || null, passwordChangedAt: user.passwordChangedAt || null } : null,
    otherFlats: others.map((o) => ({ _id: o._id, building: o.building?.name || null, flat: o.flat?.number || null, residentType: o.residentType, status: o.status })),
    activity: { complaints, unpaidInvoices: openInvoices[0]?.n || 0, duePaise: openInvoices[0]?.due || 0 },
    // Why the society can't edit this account (null = it can).
    editBlocked: managed ? null : staff ? 'This resident is also society staff. Staff change their own details and password.' : !user || user.platformRole !== 'user' || user.accountType === 'vendor' ? 'This account is managed by NIVASA.' : 'This person is no longer a resident.',
  });
}

/** Society edits a resident's name / email / mobile / resident type. Unique email and mobile; audited; resident notified. */
async function updateMembershipDetails(req, res) {
  const { m, user } = await societyManagedMember(req);
  const b = req.valid.body;
  if (b.email && b.email !== user.email && (await User.exists({ email: b.email, _id: { $ne: user._id } }))) throw conflict('Another account already uses this email.', 'EMAIL_EXISTS');
  if (b.phone && b.phone !== user.phone && (await User.exists({ phone: b.phone, _id: { $ne: user._id } }))) throw conflict('Another account already uses this mobile number.', 'ACCOUNT_EXISTS');
  const changed = [];
  for (const k of ['name', 'email', 'phone']) {
    if (b[k] !== undefined && b[k] !== user[k]) {
      changed.push(k);
      user[k] = b[k];
    }
  }
  if (b.residentType && b.residentType !== m.residentType) {
    changed.push('residentType');
    m.residentType = b.residentType;
    await m.save();
    await PropertyOccupancy.updateMany({ membership: m._id, active: true }, { kind: b.residentType });
  }
  if (!changed.length) return res.json({ ok: true, changed });
  await user.save();
  // Audit keeps which fields changed (masked contact values), never full contact details.
  await audit(req, { action: 'membership.details_updated', targetType: 'SocietyMembership', targetId: m._id, summary: `${m.building?.name} ${m.flat?.number}: ${changed.join(', ')} changed`, changes: { fields: changed, ...(changed.includes('email') ? { email: maskEmail(user.email) } : {}), ...(changed.includes('phone') ? { phone: maskPhone(user.phone) } : {}) } });
  notifyUsers([user._id], { society: sid$1(req), type: 'membership', title: 'Your details were updated', body: `${req.society.name} updated your ${changed.map((c) => ({ name: 'name', email: 'email', phone: 'mobile number', residentType: 'resident type' })[c]).join(', ')}.${changed.includes('email') ? ' Sign in with the new email.' : ''}`, route: 'Home' }).catch(() => {});
  res.json({ ok: true, changed });
}

/** Society admin sets a new password for a resident (passwords are hashed — never viewable). Signs them out everywhere. */
async function setMembershipPassword(req, res) {
  const { m, user } = await societyManagedMember(req, { withPassword: true });
  const { password, reason } = req.valid.body;
  validatePasswordStrength(password);
  user.passwordHash = await hashPassword(password);
  user.passwordChangedAt = new Date();
  user.failedLoginCount = 0;
  user.lockedUntil = undefined;
  await user.save();
  await revokeAllSessions(user._id, 'society_password_set');
  await audit(req, { action: 'membership.password_set', targetType: 'SocietyMembership', targetId: m._id, summary: `${m.building?.name} ${m.flat?.number}: ${reason}` });
  notifyUsers([user._id], { society: sid$1(req), type: 'membership', title: 'Your password was changed', body: `${req.society.name} set a new password for your account. Ask the society office for it, then change it in the app.`, route: 'Home' }).catch(() => {});
  res.json({ ok: true });
}

// ======================= Staff =======================
async function listStaff(req, res) {
  // Gatemen have their own page (GET /society/gatemen).
  const items = await SocietyStaff.find({ society: sid$1(req), role: { $ne: 'gateman' } }).populate('user', 'name email phone status lastLoginAt').sort({ createdAt: 1 }).lean();
  res.json({ items });
}

async function inviteStaff(req, res) {
  const { name, email, phone, role, title } = req.valid.body;
  let user = await User.findOne({ email });
  if (isPlatformAdmin(user)) throw badRequest('Platform administrators cannot be added as society staff');
  if (!user) user = await User.create({ name, email, phone: phone || undefined, status: 'pending_setup' });
  // Gate staff accounts are app-only and never become panel staff.
  if (await SocietyStaff.exists({ user: user._id, role: 'gateman' })) throw conflict('This email belongs to a gate staff account. Use a different email.', 'EMAIL_TAKEN');
  const exists = await SocietyStaff.findOne({ society: sid$1(req), user: user._id });
  if (exists) throw conflict('This person is already on the staff list');
  const staff = await SocietyStaff.create({ society: sid$1(req), user: user._id, role, title, addedBy: req.user._id });
  let link;
  let emailed = false;
  if (user.status === 'pending_setup') {
    const token = await issuePasswordSetupToken(user);
    link = setupLink(token);
    emailed = await sendMail({ to: email, subject: `You've been added to ${req.society.name} on AddaApp`, text: `Set your password within 72 hours:\n\n${link}` });
  }
  await audit(req, { action: 'staff.invited', targetType: 'SocietyStaff', targetId: staff._id, summary: `${email} as ${role}` });
  res.status(201).json({ staff, setupLink: link, emailed, emailConfigured: mailConfigured() });
}

async function updateStaff(req, res) {
  const staff = await SocietyStaff.findOne({ _id: req.valid.params.id, society: sid$1(req), role: { $ne: 'gateman' } });
  if (!staff) throw notFound('Staff member');
  if (String(staff.user) === String(req.user._id) && (req.valid.body.role && req.valid.body.role !== 'admin' || req.valid.body.status === 'disabled')) {
    throw forbidden('You cannot demote or disable your own admin access');
  }
  const before = { role: staff.role, status: staff.status };
  Object.assign(staff, req.valid.body);
  if (before.role === 'admin' && (staff.role !== 'admin' || staff.status !== 'active')) {
    const otherAdmins = await SocietyStaff.countDocuments({ society: sid$1(req), role: 'admin', status: 'active', _id: { $ne: staff._id } });
    if (!otherAdmins) throw badRequest('A society must keep at least one active admin');
  }
  await staff.save();
  await audit(req, { action: 'staff.updated', targetType: 'SocietyStaff', targetId: staff._id, changes: { before, after: req.valid.body } });
  res.json(staff);
}

async function resendStaffSetup(req, res) {
  const staff = await SocietyStaff.findOne({ _id: req.valid.params.id, society: sid$1(req), role: { $ne: 'gateman' } }).populate('user');
  if (!staff) throw notFound('Staff member');
  if (staff.user.status !== 'pending_setup') throw badRequest('This person has already set a password');
  const link = setupLink(await issuePasswordSetupToken(staff.user));
  const emailed = await sendMail({ to: staff.user.email, subject: 'Your AddaApp access link', text: link });
  await audit(req, { action: 'staff.setup_link_issued', targetType: 'SocietyStaff', targetId: staff._id });
  res.json({ setupLink: link, emailed });
}

// ======================= Complaints =======================
async function listComplaints(req, res) {
  const q = req.valid.query;
  const filter = { society: sid$1(req) };
  if (q.status) filter.status = q.status;
  if (req.query.categoryId && mongoose.isValidObjectId(req.query.categoryId)) filter.category = req.query.categoryId;
  if (req.query.priority) filter.priority = String(req.query.priority);
  if (q.q) filter.$or = [{ title: new RegExp(escapeRegex(q.q), 'i') }, { ticketNumber: new RegExp(escapeRegex(q.q), 'i') }];
  res.json(await pagedFind(Complaint, filter, q, { sortable: ['createdAt', 'updatedAt', 'priority'], select: '-timeline', populate: [{ path: 'category', select: 'name' }, { path: 'raisedBy', select: 'name phone' }, { path: 'flat', select: 'number' }, { path: 'currentAssignment', select: 'assigneeName assigneeType' }] }));
}

async function getComplaintAdmin(req, res) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: sid$1(req) })
    .populate('category', 'name')
    .populate('raisedBy', 'name phone')
    .populate({ path: 'flat', select: 'number building', populate: { path: 'building', select: 'name' } })
    .populate('media')
    .populate('timeline.by', 'name')
    .lean();
  if (!c) throw notFound('Complaint');
  const assignments = await ComplaintAssignment.find({ complaint: c._id }).sort({ createdAt: -1 }).populate('assignedBy', 'name').lean();
  res.json({ ...c, media: presentMedia(c.media), assignments });
}

async function assignComplaint(req, res) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: sid$1(req) });
  if (!c) throw notFound('Complaint');
  if (['closed', 'rejected'].includes(c.status)) throw badRequest('This complaint is closed');
  await ComplaintAssignment.updateMany({ complaint: c._id, active: true }, { active: false });
  const a = await ComplaintAssignment.create({ ...req.valid.body, society: sid$1(req), complaint: c._id, assignedBy: req.user._id });
  c.currentAssignment = a._id;
  // Assigning a new complaint moves it to "assigned"; reassigning keeps the current status.
  if (c.status === 'pending') c.status = 'assigned';
  c.timeline.push({ status: c.status, note: `Assigned to ${a.assigneeName} (${a.assigneeType})${a.note ? ` — ${a.note}` : ''}`, by: req.user._id, byRole: 'staff' });
  await c.save();
  await audit(req, { action: 'complaint.assigned', targetType: 'Complaint', targetId: c._id, summary: `${c.ticketNumber} → ${a.assigneeName}` });
  notifyUsers([c.raisedBy], { society: sid$1(req), type: 'complaint', title: `${c.ticketNumber} assigned`, body: `Your complaint has been assigned to ${a.assigneeName}.`, route: 'ComplaintDetail', id: c._id }).catch(() => {});
  res.json({ _id: c._id, status: c.status, assignment: a });
}

async function updateComplaintStatus(req, res) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: sid$1(req) });
  if (!c) throw notFound('Complaint');
  const { status, note } = req.valid.body;
  if (!COMPLAINT_TRANSITIONS[c.status].includes(status)) throw badRequest(`Cannot change status from ${c.status} to ${status}`);
  if (status === 'rejected' && !note) throw badRequest('Add a note explaining the rejection');
  const previous = c.status;
  c.status = status;
  if (status === 'resolved') c.resolvedAt = new Date();
  if (status === 'closed') c.closedAt = new Date();
  c.timeline.push({ status, note, by: req.user._id, byRole: 'staff' });
  await c.save();
  await audit(req, { action: 'complaint.status_changed', targetType: 'Complaint', targetId: c._id, summary: `${c.ticketNumber}: ${previous} → ${status}` });
  notifyUsers([c.raisedBy], { society: sid$1(req), type: 'complaint', title: `${c.ticketNumber} is now ${status.replace('_', ' ')}`, body: note || c.title, route: 'ComplaintDetail', id: c._id }).catch(() => {});
  res.json({ _id: c._id, status: c.status });
}

async function addComplaintRemark(req, res) {
  const c = await Complaint.findOne({ _id: req.valid.params.id, society: sid$1(req) });
  if (!c) throw notFound('Complaint');
  c.timeline.push({ status: c.status, note: req.valid.body.note, by: req.user._id, byRole: 'staff' });
  await c.save();
  notifyUsers([c.raisedBy], { society: sid$1(req), type: 'complaint', title: `Update on ${c.ticketNumber}`, body: req.valid.body.note.slice(0, 140), route: 'ComplaintDetail', id: c._id }).catch(() => {});
  res.json({ ok: true });
}

// ======================= Categories (society-specific) =======================
async function listSocietyCategories(req, res) {
  const kind = ['complaint', 'service'].includes(req.query.kind) ? req.query.kind : 'complaint';
  const items = await ServiceCategory.find({ kind, $or: [{ society: null }, { society: sid$1(req) }] }).sort({ society: 1, sortOrder: 1, name: 1 }).lean();
  res.json({ items: items.map((c) => ({ ...c, scope: c.society ? 'society' : 'platform' })) });
}

async function createSocietyCategory(req, res) {
  if (req.valid.body.kind === 'marketplace') throw badRequest('Marketplace categories are managed by the platform');
  assertServiceIcon(req.valid.body.kind, req.valid.body.icon);
  const c = await ServiceCategory.create({ ...req.valid.body, society: sid$1(req) });
  await audit(req, { action: 'category.created', targetType: 'ServiceCategory', targetId: c._id, summary: c.name });
  res.status(201).json(c);
}

async function updateSocietyCategory(req, res) {
  const existing = await ServiceCategory.findOne({ _id: req.valid.params.id, society: sid$1(req) }).select('kind').lean();
  if (!existing) throw notFound('Category (only society categories can be edited here)');
  assertServiceIcon(req.valid.body.kind || existing.kind, req.valid.body.icon);
  const c = await ServiceCategory.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, req.valid.body, { returnDocument: 'after', runValidators: true });
  if (!c) throw notFound('Category (only society categories can be edited here)');
  res.json(c);
}

async function deleteSocietyCategory(req, res) {
  await removeCategory(req, { _id: req.valid.params.id, society: sid$1(req) });
  res.json({ ok: true });
}

// ======================= Announcements =======================
async function listAnnouncementsAdmin(req, res) {
  res.json(await pagedFind(Announcement, { society: sid$1(req), ...(req.valid.query.status && { status: req.valid.query.status }) }, req.valid.query, { populate: { path: 'createdBy', select: 'name' } }));
}

async function createAnnouncement(req, res) {
  const attachments = await claimMedia(req.valid.body.attachments, { owner: req.user._id, purpose: 'announcement' });
  const a = await Announcement.create({ ...req.valid.body, attachments, scope: 'society', society: sid$1(req), createdBy: req.user._id });
  await audit(req, { action: 'announcement.published', targetType: 'Announcement', targetId: a._id, summary: a.title });
  notifySocietyResidents(sid$1(req), { type: 'announcement', title: a.important ? `Important: ${a.title}` : a.title, body: a.body.slice(0, 140), route: 'NoticeDetail', id: a._id }).catch(() => {});
  res.status(201).json(a);
}

async function updateAnnouncement(req, res) {
  const body = { ...req.valid.body };
  if (body.attachments) {
    // Files already on this notice (possibly uploaded by another staff member) are kept; only new ones must be the caller's uploads.
    const current = await Announcement.findOne({ _id: req.valid.params.id, society: sid$1(req) }).select('attachments').lean();
    if (!current) throw notFound('Announcement');
    const existing = new Set((current.attachments || []).map(String));
    const keep = body.attachments.filter((x) => existing.has(String(x)));
    const added = await claimMedia(body.attachments.filter((x) => !existing.has(String(x))), { owner: req.user._id, purpose: 'announcement' });
    body.attachments = [...keep, ...added];
  }
  const a = await Announcement.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, body, { returnDocument: 'after', runValidators: true });
  if (!a) throw notFound('Announcement');
  await audit(req, { action: 'announcement.updated', targetType: 'Announcement', targetId: a._id });
  res.json(a);
}

async function archiveAnnouncement(req, res) {
  const a = await Announcement.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, { status: 'archived' }, { returnDocument: 'after' });
  if (!a) throw notFound('Announcement');
  await audit(req, { action: 'announcement.archived', targetType: 'Announcement', targetId: a._id });
  res.json(a);
}

// ======================= Community moderation & polls =======================
async function listPostsAdmin(req, res) {
  const q = req.valid.query;
  const filter = { society: sid$1(req), ...(q.status ? { status: q.status } : { status: { $ne: 'removed' } }) };
  if (req.query.reported === 'true') filter.reportCount = { $gt: 0 };
  const page = await pagedFind(CommunityPost, filter, q, { sortable: ['createdAt', 'reportCount'], select: '-likes', populate: [{ path: 'author', select: 'name phone' }, { path: 'media' }] });
  res.json({ ...page, items: page.items.map((p) => ({ ...p, media: presentMedia(p.media) })) });
}

async function createOfficialPost(req, res) {
  const post = await CommunityPost.create({ society: sid$1(req), author: req.user._id, body: req.valid.body.body, official: true });
  await audit(req, { action: 'post.official_created', targetType: 'CommunityPost', targetId: post._id });
  res.status(201).json(post);
}

async function moderatePost(req, res) {
  const { action, note } = req.valid.body;
  const status = { hide: 'hidden', remove: 'removed', restore: 'published' }[action];
  const p = await CommunityPost.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, { status, moderatedBy: req.user._id, moderationNote: note }, { returnDocument: 'after' });
  if (!p) throw notFound('Post');
  await ContentReport.updateMany({ targetType: 'post', targetId: p._id, status: 'open' }, { status: action === 'restore' ? 'dismissed' : 'actioned', resolvedBy: req.user._id, resolvedAt: new Date() });
  await audit(req, { action: `post.${action}`, targetType: 'CommunityPost', targetId: p._id, summary: note });
  res.json({ _id: p._id, status: p.status });
}

async function moderateComment(req, res) {
  const { action, note } = req.valid.body;
  const status = { hide: 'hidden', remove: 'removed', restore: 'published' }[action];
  const c = await Comment.findOne({ _id: req.valid.params.id, society: sid$1(req) });
  if (!c) throw notFound('Comment');
  const wasVisible = c.status === 'published';
  c.status = status;
  await c.save();
  if (wasVisible !== (status === 'published')) await CommunityPost.updateOne({ _id: c.post }, { $inc: { commentCount: status === 'published' ? 1 : -1 } });
  await ContentReport.updateMany({ targetType: 'comment', targetId: c._id, status: 'open' }, { status: action === 'restore' ? 'dismissed' : 'actioned', resolvedBy: req.user._id, resolvedAt: new Date() });
  await audit(req, { action: `comment.${action}`, targetType: 'Comment', targetId: c._id, summary: note });
  res.json({ _id: c._id, status: c.status });
}

async function listContentReports(req, res) {
  const page = await pagedFind(ContentReport, { society: sid$1(req), status: req.valid.query.status || 'open' }, req.valid.query, { populate: { path: 'reporter', select: 'name' } });
  // Attach a preview of the reported content.
  const items = await Promise.all(
    page.items.map(async (r) => {
      const Model = { post: CommunityPost, comment: Comment, property: PropertyListing, marketplace: MarketplaceListing }[r.targetType];
      const t = await Model.findById(r.targetId).select('body title status moderationStatus').lean();
      return { ...r, target: t ? { _id: t._id, preview: (t.body || t.title || '').slice(0, 200), status: t.status || t.moderationStatus } : null };
    }),
  );
  res.json({ ...page, items });
}

async function dismissReport(req, res) {
  const r = await ContentReport.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req), status: 'open' }, { status: 'dismissed', resolvedBy: req.user._id, resolvedAt: new Date() }, { returnDocument: 'after' });
  if (!r) throw notFound('Report');
  res.json(r);
}

/** Ended = closed by staff, or its closing time has passed. */
const pollEnded = (p, now = new Date()) => p.status !== 'open' || Boolean(p.closesAt && new Date(p.closesAt) <= now);
const eligibleVoters = async (societyId) => (await SocietyMembership.distinct('user', { society: societyId, status: 'approved' })).length;
const pct = (n, of) => (of ? Math.round((n * 1000) / of) / 10 : 0);

/** Staff view of a vote: counts, share of votes per option, turnout. */
const presentPollStaff = (p, eligible) => ({
  ...p,
  ended: pollEnded(p),
  options: p.options.map((o) => ({ ...o, percent: pct(o.votes || 0, p.totalVotes || 0) })),
  eligibleVoters: eligible,
  turnoutPercent: pct(p.totalVotes || 0, eligible),
});

async function listPollsAdmin(req, res) {
  const now = new Date();
  const filter = { society: sid$1(req), status: { $ne: 'removed' } };
  if (req.valid.query.status === 'open') Object.assign(filter, { status: 'open', $or: [{ closesAt: null }, { closesAt: { $gt: now } }] });
  if (req.valid.query.status === 'ended') Object.assign(filter, { $or: [{ status: 'closed' }, { status: 'open', closesAt: { $lte: now } }] });
  const [data, eligible] = await Promise.all([pagedFind(Poll, filter, req.valid.query, { populate: { path: 'createdBy', select: 'name' } }), eligibleVoters(sid$1(req))]);
  res.json({ ...data, items: data.items.map((p) => presentPollStaff(p, eligible)) });
}

/** One vote with who voted what (name, flat, option, time). */
async function getPollAdmin(req, res) {
  const p = await Poll.findOne({ _id: req.valid.params.id, society: sid$1(req), status: { $ne: 'removed' } }).populate('createdBy', 'name').populate('resultBy', 'name').populate('closedBy', 'name').lean();
  if (!p) throw notFound('Vote');
  const [eligible, votes] = await Promise.all([eligibleVoters(sid$1(req)), PollVote.find({ poll: p._id }).sort({ createdAt: -1 }).limit(5000).populate('user', 'name').populate('flat', 'number').lean()]);
  const label = Object.fromEntries(p.options.map((o) => [String(o._id), o.label]));
  res.json({
    ...presentPollStaff(p, eligible),
    votes: votes.map((v) => ({ _id: v._id, name: v.user?.name || 'Member', flat: v.flat?.number || null, option: String(v.option), optionLabel: label[String(v.option)] || '—', votedAt: v.createdAt })),
  });
}

/** Result text, only once the vote has ended. Editing it later is allowed (audited); members are notified once. */
async function publishPollResult(req, res) {
  const p = await Poll.findOne({ _id: req.valid.params.id, society: sid$1(req), status: { $ne: 'removed' } });
  if (!p) throw notFound('Vote');
  if (!pollEnded(p)) throw conflict('Publish the result after the vote ends (or end it now).', 'POLL_OPEN');
  const first = !p.resultPublishedAt;
  p.result = req.valid.body.result;
  p.resultPublishedAt = new Date();
  p.resultBy = req.user._id;
  await p.save();
  await audit(req, { action: first ? 'poll.result_published' : 'poll.result_updated', targetType: 'Poll', targetId: p._id, summary: p.question });
  if (first) notifySocietyResidents(sid$1(req), { type: 'poll', title: `Vote result: ${p.question}`.slice(0, 160), body: p.result.slice(0, 140), route: 'Poll', id: p._id }).catch(() => {});
  await p.populate('resultBy', 'name');
  res.json(presentPollStaff(p.toObject(), await eligibleVoters(sid$1(req))));
}

/** Only a vote nobody has voted in can be deleted; otherwise it stays for the records. */
async function deletePoll(req, res) {
  const p = await Poll.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req), status: { $ne: 'removed' }, totalVotes: 0 }, { status: 'removed' }, { returnDocument: 'after' }).lean();
  if (!p) {
    if (!(await Poll.exists({ _id: req.valid.params.id, society: sid$1(req), status: { $ne: 'removed' } }))) throw notFound('Vote');
    throw conflict('Members have already voted, so this vote is kept for the records. End it instead.', 'POLL_HAS_VOTES');
  }
  await audit(req, { action: 'poll.deleted', targetType: 'Poll', targetId: p._id, summary: p.question });
  res.json({ ok: true });
}

async function createPoll(req, res) {
  const { question, description, options, closesAt } = req.valid.body;
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) throw badRequest('Poll options must be unique');
  const p = await Poll.create({ society: sid$1(req), question, description, options: options.map((label) => ({ label })), closesAt, createdBy: req.user._id });
  await audit(req, { action: 'poll.created', targetType: 'Poll', targetId: p._id, summary: question });
  notifySocietyResidents(sid$1(req), { type: 'poll', title: 'New vote in your society', body: question, route: 'Poll', id: p._id }).catch(() => {});
  res.status(201).json(presentPollStaff(p.toObject(), await eligibleVoters(sid$1(req))));
}

async function closePoll(req, res) {
  const p = await Poll.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req), status: 'open' }, { status: 'closed', closedAt: new Date(), closedBy: req.user._id }, { returnDocument: 'after' }).lean();
  if (!p) throw notFound('Open poll');
  await audit(req, { action: 'poll.closed', targetType: 'Poll', targetId: p._id });
  res.json(presentPollStaff(p, await eligibleVoters(sid$1(req))));
}

// ======================= Facilities & bookings =======================
async function listFacilitiesAdmin(req, res) {
  res.json({ items: await Facility.find({ society: sid$1(req) }).sort({ name: 1 }).lean() });
}

async function createFacility(req, res) {
  const f = await Facility.create({ ...req.valid.body, society: sid$1(req) });
  await audit(req, { action: 'facility.created', targetType: 'Facility', targetId: f._id, summary: f.name });
  res.status(201).json(f);
}

async function updateFacility(req, res) {
  const f = await Facility.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, req.valid.body, { returnDocument: 'after', runValidators: true });
  if (!f) throw notFound('Facility');
  await audit(req, { action: 'facility.updated', targetType: 'Facility', targetId: f._id, changes: req.valid.body });
  res.json(f);
}

async function listBookingsAdmin(req, res) {
  const q = req.valid.query;
  const filter = { society: sid$1(req) };
  if (q.status) filter.status = q.status;
  if (req.query.facilityId && mongoose.isValidObjectId(req.query.facilityId)) filter.facility = req.query.facilityId;
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '')) filter.date = req.query.date;
  res.json(await pagedFind(FacilityBooking, filter, { ...q, sort: q.sort || '-start' }, { sortable: ['start', 'createdAt'], populate: [{ path: 'facility', select: 'name' }, { path: 'user', select: 'name phone' }, { path: 'membership', select: 'flat', populate: { path: 'flat', select: 'number' } }] }));
}

async function decideBooking(req, res) {
  const { decision, reason } = req.valid.body;
  const b = await FacilityBooking.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req), status: 'pending' }, { status: decision, decisionReason: reason, decidedBy: req.user._id }, { returnDocument: 'after' }).populate('facility', 'name');
  if (!b) throw notFound('Pending booking');
  await audit(req, { action: `booking.${decision}`, targetType: 'FacilityBooking', targetId: b._id, summary: reason });
  notifyUsers([b.user], { society: sid$1(req), type: 'booking', title: `${b.facility?.name} booking ${decision === 'confirmed' ? 'confirmed' : 'declined'}`, body: `${b.date}${reason ? ` — ${reason}` : ''}`, route: 'Bookings' }).catch(() => {});
  res.json(b);
}

async function cancelBookingAdmin(req, res) {
  const b = await FacilityBooking.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req), status: { $in: ['pending', 'confirmed'] } }, { status: 'cancelled', cancelledAt: new Date(), decisionReason: req.valid.body.reason, decidedBy: req.user._id }, { returnDocument: 'after' }).populate('facility', 'name');
  if (!b) throw notFound('Active booking');
  await audit(req, { action: 'booking.cancelled_by_staff', targetType: 'FacilityBooking', targetId: b._id, summary: req.valid.body.reason });
  if (b.payment?.status === 'paid' && b.payment.providerOrderId) {
    await FacilityBooking.updateOne({ _id: b._id, 'payment.status': 'paid' }, { 'payment.status': 'refund_pending' });
    const go = await GatewayOrder.findOne({ orderId: b.payment.providerOrderId });
    await refundGatewayOrder(go, b.payment.amountPaise, 'Booking cancelled by the society', 'cancel').catch((err) => logger.error({ err: err.message }, 'Facility refund failed'));
  }
  notifyUsers([b.user], { society: sid$1(req), type: 'booking', title: `${b.facility?.name} booking cancelled`, body: req.valid.body.reason, route: 'Bookings' }).catch(() => {});
  res.json(b);
}

// ======================= Service requests =======================
async function listServiceRequestsAdmin(req, res) {
  const filter = { society: sid$1(req), ...(req.valid.query.status && { status: req.valid.query.status }) };
  res.json(await pagedFind(ServiceRequest, filter, req.valid.query, { populate: [{ path: 'category', select: 'name' }, { path: 'user', select: 'name phone' }, { path: 'flat', select: 'number' }] }));
}

async function updateServiceRequest(req, res) {
  const sr = await ServiceRequest.findOne({ _id: req.valid.params.id, society: sid$1(req) });
  if (!sr) throw notFound('Service request');
  const { status, note, scheduledFor, assigneeName } = req.valid.body;
  if (!SERVICE_REQUEST_TRANSITIONS[sr.status].includes(status)) throw badRequest(`Cannot change status from ${sr.status} to ${status}`);
  sr.status = status;
  if (scheduledFor) sr.scheduledFor = scheduledFor;
  if (assigneeName) sr.assigneeName = assigneeName;
  sr.timeline.push({ status, note, by: req.user._id });
  await sr.save();
  await audit(req, { action: 'service_request.updated', targetType: 'ServiceRequest', targetId: sr._id, summary: status });
  notifyUsers([sr.user], { society: sid$1(req), type: 'service', title: `Service request ${status}`, body: note, route: 'ServiceRequests' }).catch(() => {});
  res.json(sr);
}

// ======================= Listing moderation =======================
async function listListingsAdmin(req, res) {
  // Products have no society: never list them in a society workspace.
  const kind = req.query.kind === 'product' ? 'property' : listingKind(req.query.kind);
  const Model = LISTING_MODELS[kind];
  const filter = { society: sid$1(req), moderationStatus: req.valid.query.status || 'pending' };
  const populate = [{ path: LISTING_OWNER[kind], select: 'name phone' }, { path: 'photos' }];
  if (kind !== 'property') populate.push({ path: 'category', select: 'name icon' });
  const page = await pagedFind(Model, filter, req.valid.query, { populate });
  res.json({ ...page, items: page.items.map((l) => ({ ...l, photos: presentMedia(l.photos) })) });
}

const moderateListing = (kind) => async (req, res) => {
  const Model = LISTING_MODELS[kind];
  const { decision, note } = req.valid.body;
  const l = await Model.findOneAndUpdate({ _id: req.valid.params.id, society: sid$1(req) }, { moderationStatus: decision, moderationNote: note, moderatedBy: req.user._id, moderatedAt: new Date() }, { returnDocument: 'after' });
  if (!l) throw notFound('Listing');
  await audit(req, { action: `listing.${decision}`, targetType: kind, targetId: l._id, summary: note });
  notifyUsers([l[LISTING_OWNER[kind]]], { society: sid$1(req), type: 'listing', title: `Your ${kind === 'service' ? 'service' : 'listing'} was ${decision}`, body: note || l.title, route: LISTING_ROUTE[kind] }).catch(() => {});
  res.json({ _id: l._id, moderationStatus: l.moderationStatus });
};

// ======================= Audit =======================
async function listAuditLogs(req, res) {
  const filter = { society: sid$1(req) };
  if (req.query.action) filter.action = new RegExp(`^${escapeRegex(String(req.query.action))}`);
  res.json(await pagedFind(AuditLog, filter, req.valid.query, { select: '-hash', populate: { path: 'actor', select: 'name email' } }));
}

const sid = (req) => req.societyId;

// ---------- charges ----------
async function listCharges(req, res) {
  const [items, society] = await Promise.all([MaintenanceCharge.find({ society: sid(req) }).sort({ createdAt: 1 }).lean(), Society.findById(sid(req)).select('billing payments').lean()]);
  res.json({ items, billing: society.billing, onlinePayments: paymentAvailability(society) });
}

async function createCharge(req, res) {
  const c = await MaintenanceCharge.create({ ...req.valid.body, society: sid(req), createdBy: req.user._id });
  await audit(req, { action: 'charge.created', targetType: 'MaintenanceCharge', targetId: c._id, summary: `${c.name} ${formatINR(c.amountPaise)}` });
  res.status(201).json(c);
}

async function updateCharge(req, res) {
  const c = await MaintenanceCharge.findOneAndUpdate({ _id: req.valid.params.id, society: sid(req) }, req.valid.body, { returnDocument: 'after', runValidators: true });
  if (!c) throw notFound('Charge');
  await audit(req, { action: 'charge.updated', targetType: 'MaintenanceCharge', targetId: c._id, changes: req.valid.body });
  res.json(c);
}

// ---------- invoices ----------
async function listInvoices(req, res) {
  const q = req.valid.query;
  const filter = { society: sid(req) };
  if (q.period) filter.period = q.period;
  if (q.buildingId) filter.building = q.buildingId;
  if (q.flatId) filter.flat = q.flatId;
  if (q.status === 'open') filter.status = { $in: ['unpaid', 'partially_paid'] };
  else if (q.status) filter.status = q.status;
  if (q.overdue === 'true') Object.assign(filter, { status: { $in: ['unpaid', 'partially_paid'] }, dueDate: { $lt: new Date() } });
  if (q.q) filter.invoiceNumber = new RegExp(escapeRegex(q.q), 'i');
  const page = await pagedFind(MaintenanceInvoice, filter, { ...q, sort: q.sort || '-createdAt' }, { sortable: ['createdAt', 'dueDate', 'period', 'totalPaise'], populate: [{ path: 'flat', select: 'number' }, { path: 'building', select: 'name' }] });
  const agg = await MaintenanceInvoice.aggregate([
    { $match: { ...filter, society: new mongoose.Types.ObjectId(String(sid(req))), active: true } },
    { $group: { _id: null, billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' } } },
  ]);
  res.json({
    ...page,
    items: page.items.map((i) => ({ ...i, balancePaise: i.status === 'cancelled' ? 0 : i.totalPaise - i.paidPaise, overdue: ['unpaid', 'partially_paid'].includes(i.status) && new Date(i.dueDate) < new Date() })),
    totals: { billedPaise: agg[0]?.billed || 0, collectedPaise: agg[0]?.collected || 0, outstandingPaise: (agg[0]?.billed || 0) - (agg[0]?.collected || 0) },
  });
}

async function generate(req, res) {
  const { period, buildingId, dueDate } = req.valid.body;
  const result = await generateInvoices(sid(req), period, { actorId: req.user._id, buildingId, dueDate: dueDate ? istDate(dueDate, '23:59') : undefined });
  await audit(req, { action: 'invoice.generated', targetType: 'Society', targetId: sid(req), summary: `${periodLabel(period)}: ${result.created} created, ${result.alreadyBilled} already billed, ${result.zeroAmount} zero-amount` });
  res.status(201).json({ ...result, invoices: undefined });
}

async function getInvoiceAdmin(req, res) {
  const inv = await MaintenanceInvoice.findOne({ _id: req.valid.params.id, society: sid(req) }).populate('flat', 'number areaSqft').populate('building', 'name').lean({ virtuals: true });
  if (!inv) throw notFound('Invoice');
  const payments = await Payment.find({ invoice: inv._id }).sort({ createdAt: -1 }).populate('receipt', 'receiptNumber').populate('recordedBy', 'name').populate('payer', 'name phone').lean();
  res.json({ ...inv, balancePaise: inv.status === 'cancelled' ? 0 : inv.totalPaise - inv.paidPaise, payments });
}

async function cancel(req, res) {
  const inv = await cancelInvoice(req.valid.params.id, sid(req), req.valid.body.reason);
  await audit(req, { action: 'invoice.cancelled', targetType: 'MaintenanceInvoice', targetId: inv._id, summary: `${inv.invoiceNumber}: ${req.valid.body.reason}` });
  res.json(inv);
}

async function recordPayment(req, res) {
  const payment = await recordOfflinePayment(req, req.valid.params.id, { ...req.valid.body, paidOn: req.valid.body.paidOn ? istDate(req.valid.body.paidOn, '12:00') : undefined });
  res.status(201).json(payment);
}

async function sendReminders(req, res) {
  const open = await MaintenanceInvoice.find({ society: sid(req), active: true, status: { $in: ['unpaid', 'partially_paid'] } }).lean();
  for (const inv of open) {
    notifyFlatResidents(sid(req), inv.flat, {
      type: 'reminder',
      title: inv.dueDate < new Date() ? 'Maintenance payment overdue' : 'Maintenance payment reminder',
      body: `${formatINR(inv.totalPaise - inv.paidPaise)} pending for ${periodLabel(inv.period)}.`,
      route: 'Invoice',
      id: inv._id,
    }).catch(() => {});
  }
  await audit(req, { action: 'invoice.reminders_sent', targetType: 'Society', targetId: sid(req), summary: `${open.length} invoices` });
  res.json({ reminded: open.length });
}

// ---------- payments ----------
async function listPayments(req, res) {
  const q = req.valid.query;
  const filter = { society: sid(req) };
  if (q.status) filter.status = q.status;
  if (req.query.channel === 'online' || req.query.channel === 'offline') filter.channel = req.query.channel;
  res.json(await pagedFind(Payment, filter, q, { sortable: ['createdAt', 'paidOn', 'amountPaise'], select: '-statusHistory', populate: [{ path: 'invoice', select: 'invoiceNumber period' }, { path: 'flat', select: 'number' }, { path: 'receipt', select: 'receiptNumber' }, { path: 'payer', select: 'name' }] }));
}

async function getPaymentAdmin(req, res) {
  const p = await Payment.findOne({ _id: req.valid.params.id, society: sid(req) }).populate('invoice', 'invoiceNumber period totalPaise').populate('flat', 'number').populate('receipt').populate('payer', 'name phone').populate('recordedBy', 'name').lean();
  if (!p) throw notFound('Payment');
  res.json(p);
}

async function reversePayment(req, res) {
  res.json(await reverseOfflinePayment(req, req.valid.params.id, req.valid.body.reason));
}

async function refundPayment(req, res) {
  res.json(await requestGatewayRefund(req, req.valid.params.id, req.valid.body.amountPaise, req.valid.body.reason));
}

async function receiptPdfAdmin(req, res) {
  const r = await Receipt.findOne({ _id: req.valid.params.id, society: sid(req) }).populate('invoice', 'invoiceNumber period').lean();
  if (!r) throw notFound('Receipt');
  const [society, flat, payment] = await Promise.all([Society.findById(sid(req)).lean(), Flat.findById(r.flat).populate('building', 'name').lean(), Payment.findById(r.payment).lean()]);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${r.receiptNumber.replace(/[^\w-]/g, '_')}.pdf"`);
  receiptToPdf({ receipt: r, society, invoice: r.invoice, flat, payment }).pipe(res);
}

// ---------- expenses & income ----------
async function listExpenses(req, res) {
  const q = req.valid.query;
  const filter = { society: sid(req), status: q.status || 'recorded' };
  if (q.q) filter.$or = [{ vendor: new RegExp(escapeRegex(q.q), 'i') }, { category: new RegExp(escapeRegex(q.q), 'i') }, { description: new RegExp(escapeRegex(q.q), 'i') }];
  const page = await pagedFind(Expense, filter, { ...q, sort: q.sort || '-paidOn' }, { sortable: ['paidOn', 'amountPaise', 'createdAt'], populate: [{ path: 'recordedBy', select: 'name' }, { path: 'attachments' }] });
  const categories = await Expense.distinct('category', { society: sid(req) });
  res.json({ ...page, items: page.items.map((e) => ({ ...e, attachments: presentMedia(e.attachments) })), categories });
}

async function createExpense(req, res) {
  const { attachments, paidOn, ...data } = req.valid.body;
  const media = await claimMedia(attachments, { owner: req.user._id, purpose: 'expense' });
  const date = istDate(paidOn, '12:00');
  const expense = await mongoose.connection.transaction(async (session) => {
    const [e] = await Expense.create([{ ...data, paidOn: date, attachments: media, society: sid(req), recordedBy: req.user._id }], { session });
    await postLedgerEntry({ society: sid(req), date, direction: 'debit', amountPaise: e.amountPaise, account: e.account, category: e.category, entryType: 'expense', sourceType: 'expense', sourceId: e._id, memo: [e.vendor, e.description].filter(Boolean).join(' — '), createdBy: req.user._id, eventKey: `expense:${e._id}` }, session);
    await audit(req, { action: 'expense.recorded', targetType: 'Expense', targetId: e._id, summary: `${e.category} ${formatINR(e.amountPaise)}` }, session);
    return e;
  });
  res.status(201).json(expense);
}

/** Expenses are never deleted: voiding keeps the record and posts a reversing ledger entry. */
async function voidExpense(req, res) {
  const result = await mongoose.connection.transaction(async (session) => {
    const e = await Expense.findOne({ _id: req.valid.params.id, society: sid(req) }).session(session);
    if (!e) throw notFound('Expense');
    if (e.status === 'voided') throw conflict('This expense is already voided');
    e.status = 'voided';
    e.voidReason = req.valid.body.reason;
    e.voidedBy = req.user._id;
    e.voidedAt = new Date();
    await e.save({ session });
    const original = await FinancialLedgerEntry.findOne({ society: sid(req), eventKey: `expense:${e._id}` }).session(session);
    if (original) await reverseLedgerEntry(original._id, { memo: `Expense voided: ${req.valid.body.reason}`, createdBy: req.user._id }, session);
    await audit(req, { action: 'expense.voided', targetType: 'Expense', targetId: e._id, summary: req.valid.body.reason }, session);
    return e;
  });
  res.json(result);
}

async function recordOtherIncome(req, res) {
  const { receivedOn, ...data } = req.valid.body;
  const id = new mongoose.Types.ObjectId();
  const entry = await postLedgerEntry({ society: sid(req), date: istDate(receivedOn, '12:00'), direction: 'credit', amountPaise: data.amountPaise, account: data.account, category: data.category, entryType: 'other_income', sourceType: 'adjustment', sourceId: id, memo: data.description, createdBy: req.user._id, eventKey: `income:${id}` });
  await audit(req, { action: 'income.recorded', targetType: 'FinancialLedgerEntry', targetId: entry._id, summary: `${data.category} ${formatINR(data.amountPaise)}` });
  res.status(201).json(entry);
}

async function postAdjustment(req, res) {
  const id = new mongoose.Types.ObjectId();
  const { date, ...data } = req.valid.body;
  const entry = await postLedgerEntry({ society: sid(req), date: date ? istDate(date, '12:00') : new Date(), ...data, entryType: 'adjustment', sourceType: 'adjustment', sourceId: id, createdBy: req.user._id, eventKey: `adjustment:${id}` });
  await audit(req, { action: 'ledger.adjustment', targetType: 'FinancialLedgerEntry', targetId: entry._id, summary: `${data.direction} ${formatINR(data.amountPaise)}: ${data.memo}` });
  res.status(201).json(entry);
}

async function reverseEntry(req, res) {
  const original = await FinancialLedgerEntry.findOne({ _id: req.valid.params.id, society: sid(req) }).lean();
  if (!original) throw notFound('Ledger entry');
  if (!['adjustment', 'other_income', 'opening'].includes(original.entryType)) throw badRequest('Payments and expenses are reversed from their own screens so linked records stay consistent');
  const rev = await reverseLedgerEntry(original._id, { memo: `Reversed: ${req.valid.body.reason}`, createdBy: req.user._id });
  await audit(req, { action: 'ledger.reversed', targetType: 'FinancialLedgerEntry', targetId: original._id, summary: req.valid.body.reason });
  res.status(201).json(rev);
}

async function setOpeningBalance(req, res) {
  const { amountPaise, asOf, account } = req.valid.body;
  const existing = await FinancialLedgerEntry.findOne({ society: sid(req), entryType: 'opening' }).lean();
  if (existing) throw conflict('An opening balance is already recorded. Post an adjustment to correct it.');
  if (amountPaise === 0) throw badRequest('Opening balance must be non-zero');
  const entry = await postLedgerEntry({ society: sid(req), date: istDate(asOf), direction: amountPaise > 0 ? 'credit' : 'debit', amountPaise: Math.abs(amountPaise), account, category: 'Opening balance', entryType: 'opening', sourceType: 'society', sourceId: sid(req), memo: 'Opening balance', createdBy: req.user._id, eventKey: 'opening-balance' });
  await Society.updateOne({ _id: sid(req) }, { openingBalancePaise: amountPaise, openingBalanceDate: istDate(asOf) });
  await audit(req, { action: 'ledger.opening_balance', targetType: 'Society', targetId: sid(req), summary: formatINR(amountPaise) });
  res.status(201).json(entry);
}

async function listLedger(req, res) {
  const q = req.valid.query;
  const filter = { society: sid(req) };
  if (req.query.entryType) filter.entryType = String(req.query.entryType);
  if (req.query.account) filter.account = String(req.query.account);
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') || /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '')) {
    filter.date = {};
    if (req.query.from) filter.date.$gte = istDate(req.query.from);
    if (req.query.to) filter.date.$lt = new Date(istDate(req.query.to).getTime() + 86400_000);
  }
  const page = await pagedFind(FinancialLedgerEntry, filter, { ...q, sort: q.sort || '-date' }, { sortable: ['date', 'amountPaise', 'createdAt'], populate: { path: 'createdBy', select: 'name' } });
  // Flag entries that already have a reversal so the panel can disable "Reverse" without guessing.
  const reversals = await FinancialLedgerEntry.find({ society: sid(req), reverses: { $in: page.items.map((e) => e._id) } }).select('reverses').lean();
  const reversed = new Set(reversals.map((r) => String(r.reverses)));
  res.json({ ...page, items: page.items.map((e) => ({ ...e, reversed: reversed.has(String(e._id)) })) });
}

// ---------- reports ----------
function listReportTypes(_req, res) {
  res.json({
    items: [
      { type: 'collection-monthly', label: 'Monthly collection', params: ['period'] },
      { type: 'collection-yearly', label: 'Yearly collection', params: ['year'] },
      { type: 'dues', label: 'Flat-wise pending dues', params: [] },
      { type: 'resident-statement', label: 'Resident payment statement', params: ['flatId'] },
      { type: 'income-expense', label: 'Income & expense summary', params: ['from', 'to'] },
      { type: 'vendor-expenditure', label: 'Vendor expenditure', params: ['from', 'to'] },
      { type: 'ledger', label: 'Transaction ledger', params: ['from', 'to'] },
      { type: 'audit-summary', label: 'Audit-supporting statement', params: ['from', 'to'] },
    ].filter((r) => REPORT_TYPES.includes(r.type)),
  });
}

async function report(req, res) {
  const { format, ...query } = req.valid.query;
  const society = await Society.findById(sid(req)).lean();
  const data = await buildReport(society, req.params.type, query);
  await audit(req, { action: 'report.generated', targetType: 'Report', targetId: req.params.type, summary: `${data.title} (${format})` });
  const filename = `${req.params.type}-${new Date().toISOString().slice(0, 10)}`;
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
    return reportToPdf(data).pipe(res);
  }
  if (format === 'xlsx') {
    const buf = await reportToXlsx(data);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
    return res.send(Buffer.from(buf));
  }
  return res.json(data);
}

// ======================= Overview =======================
const OVERVIEW_COUNT_PERMS = { societies: 'societies.view', suspended: 'societies.view', openComplaints: 'societies.view', pendingRegistrations: 'applications.view', users: 'accounts.view', newUsers30d: 'accounts.view', members: 'members.view', pendingMembers: 'members.view', pendingListings: 'listings.view', openReports: 'reports.view', vendors: 'vendors.view', pendingKyc: 'vendors.view', pendingAds: 'ads.view' };

async function overview(_req, res) {
  const since = new Date(Date.now() - 30 * 86400_000);
  const [societies, suspended, pendingRegistrations, users, newUsers, members, pendingMembers, openComplaints, pendingListings, openReports, payments30, invoiceTotals, vendors, pendingKyc, pendingAds] = await Promise.all([
    Society.countDocuments({ status: 'active' }),
    Society.countDocuments({ status: 'suspended' }),
    SocietyRegistration.countDocuments({ status: { $in: ['submitted', 'under_review'] } }),
    User.countDocuments({ platformRole: 'user' }),
    User.countDocuments({ platformRole: 'user', createdAt: { $gte: since } }),
    SocietyMembership.countDocuments({ status: 'approved' }),
    SocietyMembership.countDocuments({ status: 'pending' }),
    Complaint.countDocuments({ status: { $in: ['pending', 'assigned', 'in_progress'] } }),
    pendingListingCount({}),
    ContentReport.countDocuments({ status: 'open' }),
    Payment.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: { channel: '$channel', status: '$status' }, total: { $sum: '$amountPaise' }, n: { $sum: 1 } } }]),
    MaintenanceInvoice.aggregate([{ $match: { active: true } }, { $group: { _id: null, billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' } } }]),
    User.countDocuments({ accountType: 'vendor' }),
    VendorProfile.countDocuments({ kycStatus: 'pending' }),
    AdCampaign.countDocuments({ status: 'pending' }),
  ]);
  const body = {
    counts: { societies, suspended, pendingRegistrations, users, newUsers30d: newUsers, members, pendingMembers, openComplaints, pendingListings, openReports, vendors, pendingKyc, pendingAds, subAdminPayouts: await SubAdminPayout.countDocuments({ status: 'requested' }) },
    payments30d: payments30.map((p) => ({ channel: p._id.channel, status: p._id.status, totalPaise: p.total, count: p.n })),
    billing: { billedPaise: invoiceTotals[0]?.billed || 0, collectedPaise: invoiceTotals[0]?.collected || 0 },
  };
  // Sidebar badges for sub-admins: drop every number from an area they can't see.
  if (_req.user.platformRole !== 'super_admin') {
    for (const [key, perm] of Object.entries(OVERVIEW_COUNT_PERMS)) if (!platformAllows(_req.user, perm)) delete body.counts[key];
    delete body.counts.subAdminPayouts; // owner only (Partner payouts page)
    body.counts.myOpenVisits = await PartnerVisit.countDocuments({ partner: _req.user._id, status: 'assigned' }); // My visits badge
    if (!platformAllows(_req.user, 'payments.view')) {
      delete body.payments30d;
      delete body.billing;
    }
  }
  res.json(body);
}

// ======================= Registrations =======================
async function listRegistrations(req, res) {
  const q = req.valid.query;
  const filter = q.status ? { status: q.status } : { status: { $in: ['submitted', 'under_review'] } };
  if (q.q) filter.$or = [{ societyName: new RegExp(escapeRegex(q.q), 'i') }, { referenceCode: q.q.toUpperCase() }, { city: new RegExp(escapeRegex(q.q), 'i') }];
  const page = await pagedFind(SocietyRegistration, filter, q, { sortable: ['createdAt', 'submittedAt'] });
  await SocietyRegistration.populate(page.items, { path: 'submittedBy', select: 'name platformRole' });
  res.json(page);
}

async function getRegistration(req, res) {
  const r = await SocietyRegistration.findById(req.valid.params.id).populate('documents').populate('layoutPlan').populate('photos').populate('reviewedBy', 'name').populate('submittedBy', 'name platformRole').lean();
  if (!r) throw notFound('Registration');
  res.json({ ...r, documents: presentMedia(r.documents), layoutPlan: r.layoutPlan ? presentMedia([r.layoutPlan])[0] : null, photos: presentMedia(r.photos || []), location: presentLocation(r), locationLabel: undefined });
}

/** Master Admin / Partner app "Add society": an application submitted for approval (permission onboarding.manage). */
async function createPlatformRegistration(req, res) {
  const { documents, location, layoutPlan, photos, ...data } = req.valid.body;
  const docIds = await attachRegistrationDocs(documents);
  const [planId] = await attachRegistrationDocs([layoutPlan]);
  if (docIds.some((d) => String(d) === String(planId))) throw badRequest('Upload the layout plan separately from the other documents');
  const photoIds = await attachRegistrationDocs(photos);
  if (photoIds.some((p) => String(p) === String(planId) || docIds.some((d) => String(d) === String(p)))) throw new AppError(400, 'VALIDATION_ERROR', 'Society photos must be separate from the layout plan and documents', [{ path: 'photos', message: 'Upload the society photos separately from the layout plan and documents' }]);
  if (await UploadedMedia.exists({ _id: { $in: photoIds }, mimeType: { $not: /^image\// } })) throw new AppError(400, 'VALIDATION_ERROR', 'Society photos must be images', [{ path: 'photos', message: 'Society photos must be JPG, PNG or WebP images (not PDF)' }]);
  const referenceCode = `SR-${new Date().getFullYear()}-${shortCode(6)}`;
  // Nobody needs the public access key here: status shows in the Partner's "Added by me" list; approval emails the setup link.
  const reg = await SocietyRegistration.create({ ...data, ...locationFields(location), documents: docIds, layoutPlan: planId, photos: photoIds, referenceCode, accessKeyHash: sha256(randomToken(12)), status: 'submitted', submittedAt: new Date(), source: 'platform', submittedBy: req.user._id });
  await UploadedMedia.updateMany({ _id: { $in: [...docIds, planId, ...photoIds] } }, { attachedTo: `registration:${reg._id}` });
  await audit(req, { action: 'registration.created_by_platform', targetType: 'SocietyRegistration', targetId: reg._id, summary: `${reg.societyName} (${reg.referenceCode})` });
  res.status(201).json({ _id: reg._id, referenceCode: reg.referenceCode, status: reg.status, societyName: reg.societyName });
}

/** Applications this caller added (Partner "Added by me"), any status. */
async function listMyRegistrations(req, res) {
  const q = req.valid.query;
  const filter = { submittedBy: req.user._id };
  if (q.status) filter.status = q.status;
  if (q.q) filter.$or = [{ societyName: new RegExp(escapeRegex(q.q), 'i') }, { referenceCode: q.q.toUpperCase() }];
  const page = await pagedFind(SocietyRegistration, filter, q, { sortable: ['createdAt', 'submittedAt'] });
  res.json({ ...page, items: page.items.map((r) => ({ _id: r._id, referenceCode: r.referenceCode, societyName: r.societyName, city: r.city, status: r.status, submittedAt: r.submittedAt, reviewedAt: r.reviewedAt, decisionReason: r.status === 'rejected' ? r.decisionReason : undefined, society: r.society, propertyType: r.propertyDetails?.propertyType, totalUnits: r.totalUnits })) });
}

async function uploadPlatformRegistrationDocument(req, res) {
  const media = await storeUpload(req.file, { owner: req.user._id, purpose: 'registration' });
  res.status(201).json({ _id: media._id, mimeType: media.mimeType, size: media.size, originalName: media.originalName });
}

/** A Partner can't approve or reject an application they added themselves (the owner can). */
function assertNotOwnApplication(req, r) {
  if (r?.submittedBy && String(r.submittedBy) === String(req.user._id) && req.user.platformRole !== 'super_admin') throw new AppError(403, 'OWN_APPLICATION', 'You added this society, so someone else has to approve or reject it.');
}

async function markUnderReview(req, res) {
  assertNotOwnApplication(req, await SocietyRegistration.findById(req.valid.params.id).select('submittedBy').lean());
  const r = await SocietyRegistration.findOneAndUpdate({ _id: req.valid.params.id, status: 'submitted' }, { status: 'under_review', reviewedBy: req.user._id }, { returnDocument: 'after' });
  if (!r) throw badRequest('Only submitted applications can be moved to review');
  await audit(req, { action: 'registration.under_review', targetType: 'SocietyRegistration', targetId: r._id, summary: r.societyName });
  res.json(r);
}

async function rejectRegistration(req, res) {
  assertNotOwnApplication(req, await SocietyRegistration.findById(req.valid.params.id).select('submittedBy').lean());
  const r = await SocietyRegistration.findOneAndUpdate({ _id: req.valid.params.id, status: { $in: ['submitted', 'under_review'] } }, { status: 'rejected', decisionReason: req.valid.body.reason, reviewedBy: req.user._id, reviewedAt: new Date() }, { returnDocument: 'after' });
  if (!r) throw badRequest('This application is not awaiting a decision');
  await audit(req, { action: 'registration.rejected', targetType: 'SocietyRegistration', targetId: r._id, summary: `${r.societyName}: ${req.valid.body.reason}` });
  await sendMail({ to: r.email, subject: `Society registration ${r.referenceCode} update`, text: `Your application for ${r.societyName} was not approved.\nReason: ${req.valid.body.reason}\n\nYou can update and resubmit it using your reference code and access key.` });
  res.json(r);
}

/** Approval creates the Society, its first admin account (no password) and a one-time setup link. */
async function approveRegistration(req, res) {
  const outcome = await mongoose.connection.transaction(async (session) => {
    const r = await SocietyRegistration.findOne({ _id: req.valid.params.id, status: { $in: ['submitted', 'under_review'] } }).session(session);
    if (!r) throw badRequest('This application is not awaiting a decision');
    assertNotOwnApplication(req, r);
    let user = await User.findOne({ email: r.representative.email }).session(session);
    if (isPlatformAdmin(user)) throw badRequest('The representative email belongs to a platform administrator');
    if (!user) [user] = await User.create([{ name: r.representative.name, email: r.representative.email, status: 'pending_setup' }], { session });
    const [society] = await Society.create(
      [{ name: r.societyName, code: `SOC${shortCode(5)}`, addressLine: r.addressLine, area: r.area, city: r.city, state: r.state, pincode: r.pincode, phone: r.phone, email: r.email, registration: r._id, totalUnits: r.totalUnits, propertyDetails: r.propertyDetails?.propertyType ? r.propertyDetails : undefined, layoutPlan: r.layoutPlan, photos: r.photos?.length ? r.photos : undefined, ...locationFields(presentLocation(r)) }],
      { session },
    );
    await SocietyStaff.create([{ society: society._id, user: user._id, role: 'admin', title: r.representative.designation, addedBy: req.user._id }], { session });
    r.status = 'approved';
    r.society = society._id;
    r.reviewedBy = req.user._id;
    r.reviewedAt = new Date();
    r.decisionReason = req.valid.body?.reason;
    await r.save({ session });
    await audit(req, { action: 'registration.approved', society: society._id, targetType: 'SocietyRegistration', targetId: r._id, summary: `${r.societyName} → ${society.code}` }, session);
    return { registration: r, society, user };
  });
  let link;
  let emailed = false;
  if (outcome.user.status === 'pending_setup') {
    link = setupLink(await issuePasswordSetupToken(outcome.user));
    emailed = await sendMail({ to: outcome.user.email, subject: `${outcome.society.name} is approved on AddaApp`, text: `Your society has been approved.\nSociety code: ${outcome.society.code}\n\nSet your admin password within 72 hours:\n${link}` });
  }
  res.json({ society: outcome.society, adminEmail: outcome.user.email, setupLink: link, emailed, emailConfigured: mailConfigured() });
}

// ======================= Societies =======================
async function listSocieties(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.q) filter.$or = [{ name: new RegExp(escapeRegex(q.q), 'i') }, { code: q.q.toUpperCase() }, { city: new RegExp(escapeRegex(q.q), 'i') }];
  const page = await pagedFind(Society, filter, q, { sortable: ['createdAt', 'name'] });
  const ids = page.items.map((s) => s._id);
  const [members, admins] = await Promise.all([
    SocietyMembership.aggregate([{ $match: { society: { $in: ids }, status: 'approved' } }, { $group: { _id: '$society', n: { $sum: 1 } } }]),
    SocietyStaff.aggregate([{ $match: { society: { $in: ids }, status: 'active', role: { $ne: 'gateman' } } }, { $group: { _id: '$society', n: { $sum: 1 } } }]),
  ]);
  const m = Object.fromEntries(members.map((x) => [String(x._id), x.n]));
  const a = Object.fromEntries(admins.map((x) => [String(x._id), x.n]));
  res.json({ ...page, items: page.items.map((s) => ({ ...s, payoutKyc: { status: s.payoutKyc?.status || 'not_submitted' }, payout: { status: s.payout?.status || 'not_created' }, residentCount: m[String(s._id)] || 0, staffCount: a[String(s._id)] || 0 })) });
}

async function getSociety(req, res) {
  const s = await Society.findById(req.valid.params.id).populate('logo').populate('layoutPlan').populate('photos').lean();
  if (!s) throw notFound('Society');
  s.layoutPlan = s.layoutPlan ? presentMedia([s.layoutPlan])[0] : null;
  s.photos = presentMedia(s.photos || []);
  const [staff, residents, invoices] = await Promise.all([
    SocietyStaff.find({ society: s._id }).populate('user', 'name email phone status lastLoginAt').lean(),
    SocietyMembership.countDocuments({ society: s._id, status: 'approved' }),
    MaintenanceInvoice.aggregate([{ $match: { society: s._id, active: true } }, { $group: { _id: null, billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' }, n: { $sum: 1 } } }]),
  ]);
  res.json({ ...s, payoutKyc: { status: s.payoutKyc?.status || 'not_submitted' }, payout: { status: s.payout?.status || 'not_created' }, logo: logoOut(s.logo), location: presentLocation(s), locationLabel: undefined, staff: maskPersonalData(staff), residentCount: residents, financeSummary: { invoices: invoices[0]?.n || 0, billedPaise: invoices[0]?.billed || 0, collectedPaise: invoices[0]?.collected || 0 } });
}

const setSocietyStatus = (status) => async (req, res) => {
  const reason = req.valid.body?.reason;
  if (status === 'suspended' && !reason) throw badRequest('Provide a suspension reason');
  const s = await Society.findByIdAndUpdate(req.valid.params.id, { status, suspendedReason: status === 'suspended' ? reason : undefined }, { returnDocument: 'after' });
  if (!s) throw notFound('Society');
  await audit(req, { action: `society.${status === 'suspended' ? 'suspended' : 'reactivated'}`, society: s._id, targetType: 'Society', targetId: s._id, summary: reason });
  res.json(s);
};

async function updateSocietyPayments(req, res) {
  const { onlineEnabled, settlementMode, linkedAccountId } = req.valid.body;
  if (onlineEnabled && settlementMode === 'none') throw badRequest('Choose a verified settlement mode before enabling online collection');
  if (settlementMode === 'razorpay_route' && !linkedAccountId) throw badRequest('Razorpay Route requires the society linked account id (acc_...)');
  if (settlementMode === 'cashfree_split' && !/^[A-Za-z0-9_]{3,50}$/.test(linkedAccountId || '')) throw badRequest("Cashfree Easy Split needs the society's Cashfree vendor id (letters, digits, _)");
  const s = await Society.findByIdAndUpdate(
    req.valid.params.id,
    { 'payments.onlineEnabled': onlineEnabled, 'payments.settlementMode': settlementMode, 'payments.linkedAccountId': linkedAccountId, 'payments.verifiedAt': new Date(), 'payments.verifiedBy': req.user._id },
    { returnDocument: 'after' },
  );
  if (!s) throw notFound('Society');
  await audit(req, { action: 'society.payments_configured', society: s._id, targetType: 'Society', targetId: s._id, changes: { onlineEnabled, settlementMode } });
  res.json(s.payments);
}

async function addSocietyAdmin(req, res) {
  const s = await Society.findById(req.valid.params.id);
  if (!s) throw notFound('Society');
  const { name, email, phone, role } = req.valid.body;
  let user = await User.findOne({ email });
  if (isPlatformAdmin(user)) throw badRequest('Platform administrators cannot be added as society staff');
  if (!user) user = await User.create({ name, email, phone: phone || undefined, status: 'pending_setup' });
  if (await SocietyStaff.exists({ user: user._id, role: 'gateman' })) throw conflict('This email belongs to a gate staff account. Use a different email.', 'EMAIL_TAKEN');
  if (await SocietyStaff.exists({ society: s._id, user: user._id })) throw conflict('Already a staff member of this society');
  const staff = await SocietyStaff.create({ society: s._id, user: user._id, role, addedBy: req.user._id });
  let link;
  let emailed = false;
  if (user.status === 'pending_setup') {
    link = setupLink(await issuePasswordSetupToken(user));
    emailed = await sendMail({ to: email, subject: `Your ${s.name} admin access`, text: link });
  }
  await audit(req, { action: 'society.admin_added', society: s._id, targetType: 'SocietyStaff', targetId: staff._id, summary: `${email} (${role})` });
  res.status(201).json({ staff, setupLink: link, emailed });
}

async function issueStaffSetupLink(req, res) {
  const staff = await SocietyStaff.findById(req.valid.params.id).populate('user');
  if (!staff) throw notFound('Staff member');
  const link = setupLink(await issuePasswordSetupToken(staff.user, 24));
  await revokeAllSessions(staff.user._id, 'admin_reset');
  await audit(req, { action: 'staff.reset_link_issued', society: staff.society, targetType: 'User', targetId: staff.user._id });
  res.json({ setupLink: link, expiresInHours: 24 });
}

// ======================= Users =======================
async function listUsers(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (q.status) filter.status = q.status;
  if (['super_admin', 'sub_admin', 'user'].includes(req.query.role)) filter.platformRole = req.query.role;
  if (req.query.accountType === 'member' || req.query.accountType === 'vendor') filter.accountType = req.query.accountType;
  if (q.q) filter.$or = [{ name: new RegExp(escapeRegex(q.q), 'i') }, { phone: new RegExp(escapeRegex(q.q)) }, { email: new RegExp(escapeRegex(q.q), 'i') }];
  res.json(maskPersonalData(await pagedFind(User, filter, q, { sortable: ['createdAt', 'lastLoginAt', 'name'] })));
}

async function setUserStatus(req, res) {
  const { status } = req.params;
  if (!['active', 'disabled'].includes(status)) throw badRequest('Invalid status');
  if (String(req.valid.params.id) === String(req.user._id)) throw forbidden('You cannot change your own account status');
  const u = await User.findById(req.valid.params.id);
  if (!u) throw notFound('User');
  if (u.platformRole === 'super_admin') throw forbidden('Super admin accounts are managed from the server console');
  if (u.platformRole === 'sub_admin') throw forbidden('Partner accounts are managed on the Partners page');
  if (status === 'active' && u.status === 'pending_setup') throw badRequest('This account has not completed setup');
  u.status = status;
  u.disabledReason = status === 'disabled' ? req.valid.body?.reason : undefined;
  await u.save();
  if (status === 'disabled') await revokeAllSessions(u._id, 'account_disabled');
  await audit(req, { action: `user.${status === 'disabled' ? 'disabled' : 'enabled'}`, targetType: 'User', targetId: u._id, summary: req.valid.body?.reason });
  res.json(u);
}

// ======================= Listings & content =======================
async function listAllListings(req, res) {
  const kind = listingKind(req.query.kind);
  const Model = LISTING_MODELS[kind];
  const filter = { moderationStatus: req.valid.query.status || 'pending' };
  if (req.query.scope === 'independent') filter.society = null;
  if (req.query.reported === 'true') filter.reportCount = { $gt: 0 };
  const populate = [{ path: LISTING_OWNER[kind], select: 'name phone' }, ...(Model.schema.path('society') ? [{ path: 'society', select: 'name' }] : []), { path: 'photos' }];
  if (kind !== 'property') populate.push({ path: 'category', select: 'name icon' });
  const page = await pagedFind(Model, filter, req.valid.query, { sortable: ['createdAt', 'reportCount'], populate });
  res.json({ ...page, items: page.items.map((l) => ({ ...l, photos: presentMedia(l.photos) })) });
}

const moderateAnyListing = (kind) => async (req, res) => {
  const Model = LISTING_MODELS[kind];
  const { decision, note } = req.valid.body;
  const l = await Model.findByIdAndUpdate(req.valid.params.id, { moderationStatus: decision, moderationNote: note, moderatedBy: req.user._id, moderatedAt: new Date() }, { returnDocument: 'after' });
  if (!l) throw notFound('Listing');
  await ContentReport.updateMany({ targetType: kind, targetId: l._id, status: 'open' }, { status: decision === 'approved' ? 'dismissed' : 'actioned', resolvedBy: req.user._id, resolvedAt: new Date() });
  await audit(req, { action: `platform.listing_${decision}`, society: l.society, targetType: kind, targetId: l._id, summary: note });
  notifyUsers([l[LISTING_OWNER[kind]]], { type: 'listing', title: `Your ${kind === 'service' ? 'service' : kind === 'product' ? 'product' : 'listing'} was ${decision}`, body: note || l.title, route: LISTING_ROUTE[kind] }).catch(() => {});
  res.json({ _id: l._id, moderationStatus: l.moderationStatus });
};

async function listAllReports(req, res) {
  res.json(await pagedFind(ContentReport, { status: req.valid.query.status || 'open' }, req.valid.query, { populate: [{ path: 'reporter', select: 'name' }, { path: 'society', select: 'name' }] }));
}

// ======================= Categories =======================
async function listCategories(req, res) {
  const filter = { society: null };
  if (['complaint', 'service', 'marketplace', 'product'].includes(req.query.kind)) filter.kind = req.query.kind;
  res.json({ items: await ServiceCategory.find(filter).sort({ kind: 1, sortOrder: 1, name: 1 }).lean() });
}

async function createCategory(req, res) {
  assertServiceIcon(req.valid.body.kind, req.valid.body.icon);
  const c = await ServiceCategory.create({ ...req.valid.body, society: null });
  await audit(req, { action: 'platform.category_created', targetType: 'ServiceCategory', targetId: c._id, summary: `${c.kind}: ${c.name}` });
  res.status(201).json(c);
}

async function updateCategory(req, res) {
  const existing = await ServiceCategory.findOne({ _id: req.valid.params.id, society: null }).select('kind').lean();
  if (!existing) throw notFound('Category');
  assertServiceIcon(req.valid.body.kind || existing.kind, req.valid.body.icon);
  const c = await ServiceCategory.findOneAndUpdate({ _id: req.valid.params.id, society: null }, req.valid.body, { returnDocument: 'after', runValidators: true });
  if (!c) throw notFound('Category');
  await audit(req, { action: 'platform.category_updated', targetType: 'ServiceCategory', targetId: c._id, changes: req.valid.body });
  res.json(c);
}

/** How many listings / requests use a category (those keep it; it can only be hidden). */
async function categoryUsage(id) {
  const counts = await Promise.all([ServiceOffer, MarketplaceListing, Complaint, ServiceRequest, Product].map((M) => M.countDocuments({ category: id })));
  return counts.reduce((a, b) => a + b, 0);
}

async function removeCategory(req, filter) {
  const c = await ServiceCategory.findOne(filter).lean();
  if (!c) throw notFound('Category');
  const used = await categoryUsage(c._id);
  if (used) throw conflict(`"${c.name}" is used by ${used} listing${used === 1 ? '' : 's'} or request${used === 1 ? '' : 's'}, so it can't be deleted. Turn off "Active" to hide it instead.`, 'CATEGORY_IN_USE');
  await ServiceCategory.deleteOne({ _id: c._id });
  await audit(req, { action: req.platformSociety || !filter.society ? 'platform.category_deleted' : 'category.deleted', targetType: 'ServiceCategory', targetId: c._id, summary: `${c.kind}: ${c.name}` });
  return c;
}

async function deleteCategory(req, res) {
  await removeCategory(req, { _id: req.valid.params.id, society: null });
  res.json({ ok: true });
}

// ======================= Platform announcements =======================
async function listPlatformAnnouncements(req, res) {
  const filter = { scope: 'platform' };
  if (['published', 'archived'].includes(req.valid.query.status)) filter.status = req.valid.query.status;
  res.json(await pagedFind(Announcement, filter, req.valid.query, { populate: { path: 'createdBy', select: 'name' } }));
}

async function createPlatformAnnouncement(req, res) {
  const a = await Announcement.create({ ...req.valid.body, attachments: [], scope: 'platform', society: null, createdBy: req.user._id });
  await audit(req, { action: 'platform.announcement', targetType: 'Announcement', targetId: a._id, summary: a.title });
  res.status(201).json(a);
}

async function archivePlatformAnnouncement(req, res) {
  const a = await Announcement.findOneAndUpdate({ _id: req.valid.params.id, scope: 'platform' }, { status: 'archived' }, { returnDocument: 'after' });
  if (!a) throw notFound('Announcement');
  await audit(req, { action: 'platform.announcement_archived', targetType: 'Announcement', targetId: a._id });
  res.json(a);
}

// ======================= Settings & audit =======================
// Commission is set per vendor (PATCH /platform/vendors/:id/pricing); there is no platform-wide commission setting.
const SETTING_KEYS = { 'listings.requireApproval': 'boolean', 'support.email': 'string', 'support.phone': 'string', 'ads.dayOptions': 'string' };
const SETTING_DEFAULTS = { 'listings.requireApproval': true, 'ads.dayOptions': '3,7,15,30' };
/** "3, 7,15" → [3, 7, 15]; null when invalid (each 1–30 days, 1–6 distinct options). */
function parseDayOptions(v) {
  const days = String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  if (!days.length || days.length > 6 || days.some((d) => !Number.isInteger(d) || d < 1 || d > 30) || new Set(days).size !== days.length) return null;
  return days.sort((a, b) => a - b);
}
const adDayOptions = async () => parseDayOptions(await platformSetting('ads.dayOptions', SETTING_DEFAULTS['ads.dayOptions'])) || [3, 7, 15, 30];

async function listSettings(_req, res) {
  const rows = await PlatformSetting.find({}).lean();
  const values = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  res.json({ items: Object.entries(SETTING_KEYS).map(([key, type]) => ({ key, type, value: values[key] ?? SETTING_DEFAULTS[key] ?? '' })) });
}

async function updateSetting(req, res) {
  const key = req.params.key;
  if (!SETTING_KEYS[key]) throw badRequest('Unknown setting');
  if (typeof req.valid.body.value !== SETTING_KEYS[key]) throw badRequest(`Setting ${key} must be a ${SETTING_KEYS[key]}`);
  if (key === 'ads.dayOptions') {
    const days = parseDayOptions(req.valid.body.value);
    if (!days) throw badRequest('Enter 1 to 6 different day counts between 1 and 30, separated by commas (e.g. 3,7,15,30)');
    req.valid.body.value = days.join(',');
  }
  const s = await PlatformSetting.findOneAndUpdate({ key }, { value: req.valid.body.value, updatedBy: req.user._id }, { upsert: true, returnDocument: 'after' });
  await audit(req, { action: 'platform.setting_updated', targetType: 'PlatformSetting', targetId: key, changes: { value: req.valid.body.value } });
  res.json(s);
}

async function listAudit(req, res) {
  const filter = {};
  if (req.query.societyId && mongoose.isValidObjectId(req.query.societyId)) filter.society = req.query.societyId;
  if (req.query.action) filter.action = new RegExp(`^${escapeRegex(String(req.query.action))}`);
  if (req.query.actorId && mongoose.isValidObjectId(req.query.actorId)) filter.actor = req.query.actorId;
  res.json(await pagedFind(AuditLog, filter, req.valid.query, { select: '-hash', populate: [{ path: 'actor', select: 'name email platformRole' }, { path: 'society', select: 'name' }] }));
}

async function listPaymentsPlatform(req, res) {
  const filter = {};
  if (req.valid.query.status) filter.status = req.valid.query.status;
  if (req.query.societyId && mongoose.isValidObjectId(req.query.societyId)) filter.society = req.query.societyId;
  res.json(await pagedFind(Payment, filter, req.valid.query, { select: '-statusHistory', populate: [{ path: 'society', select: 'name' }, { path: 'invoice', select: 'invoiceNumber' }] }));
}

const id = validate({ params: idParam });
const page = validate({ query: pageQuery });
const reason = validate({ body: requiredReason });

/** Society Admin / staff routes. Every handler is scoped to req.societyId from the caller's staff assignment. */
const societyRouter = Router();
societyRouter.use(authenticate);
const can = requireStaff;

societyRouter.get('/overview', can('society.read'), overview$1);
societyRouter.get('/profile', can('society.read'), getProfile);
societyRouter.patch('/profile', can('society.manage'), validate({ body: societyProfile }), updateProfile);
societyRouter.patch('/billing-settings', can('finance'), validate({ body: billingSettings }), updateBilling);

societyRouter.get('/buildings', can('members.read'), listBuildings);
societyRouter.post('/buildings', can('society.manage'), validate({ body: buildingUpsert }), createBuilding);
societyRouter.patch('/buildings/:id', can('society.manage'), id, validate({ body: patchOf(buildingUpsert) }), updateBuilding);
societyRouter.get('/flats', can('members.read'), page, listFlats);
societyRouter.post('/flats', can('society.manage'), validate({ body: flatUpsert }), createFlat);
societyRouter.post('/flats/bulk', can('society.manage'), validate({ body: flatBulk }), bulkCreateFlats);
societyRouter.patch('/flats/:id', can('society.manage'), id, validate({ body: patchOf(flatUpsert) }), updateFlat);

societyRouter.get('/memberships', can('members.read'), page, listMemberships);
societyRouter.post('/memberships/:id/approve', can('members'), id, validate({ body: decision }), decideMembership('approve'));
societyRouter.post('/memberships/:id/reject', can('members'), id, validate({ body: decision }), decideMembership('reject'));
societyRouter.post('/memberships/:id/suspend', can('members'), id, validate({ body: decision }), decideMembership('suspend'));
societyRouter.post('/memberships/:id/remove', can('members'), id, validate({ body: decision }), decideMembership('remove'));
societyRouter.get('/memberships/:id', can('members.read'), id, getMembershipDetail);
societyRouter.patch('/memberships/:id/details', can('members'), id, validate({ body: memberDetailsBody }), updateMembershipDetails);
// Setting a resident's password is for the society admin only (not secretary / manager).
societyRouter.post('/memberships/:id/password', can('society.manage'), id, validate({ body: memberPasswordBody }), setMembershipPassword);

societyRouter.get('/staff', can('society.read'), listStaff);
societyRouter.post('/staff', can('staff'), validate({ body: staffInvite }), inviteStaff);
societyRouter.patch('/staff/:id', can('staff'), id, validate({ body: staffUpdate }), updateStaff);
societyRouter.post('/staff/:id/setup-link', can('staff'), id, resendStaffSetup);

// Gate security: gatemen (app-only accounts) and the read-only visitor log.
societyRouter.get('/gatemen', can('gate'), listGatemen);
societyRouter.post('/gatemen', can('gate'), validate({ body: gatemanCreate }), createGateman);
societyRouter.patch('/gatemen/:id', can('gate'), id, validate({ body: gatemanUpdate }), updateGateman);
societyRouter.post('/gatemen/:id/status', can('gate'), id, validate({ body: gatemanStatus }), setGatemanStatus);
societyRouter.post('/gatemen/:id/password', can('gate'), id, validate({ body: gatemanPassword }), setGatemanPassword);
societyRouter.get('/visitors', can('society.read'), validate({ query: visitorListQuery }), societyVisitors);

societyRouter.get('/complaints', can('complaints'), page, listComplaints);
societyRouter.get('/complaints/:id', can('complaints'), id, getComplaintAdmin);
societyRouter.post('/complaints/:id/assign', can('complaints'), id, validate({ body: complaintAssign }), assignComplaint);
societyRouter.post('/complaints/:id/status', can('complaints'), id, validate({ body: complaintStatus }), updateComplaintStatus);
societyRouter.post('/complaints/:id/remarks', can('complaints'), id, validate({ body: complaintComment }), addComplaintRemark);

societyRouter.get('/categories', can('society.read'), listSocietyCategories);
societyRouter.post('/categories', can('society.manage'), validate({ body: categoryUpsert }), createSocietyCategory);
societyRouter.patch('/categories/:id', can('society.manage'), id, validate({ body: patchOf(categoryUpsert) }), updateSocietyCategory);
societyRouter.delete('/categories/:id', can('society.manage'), id, deleteSocietyCategory);

societyRouter.get('/announcements', can('society.read'), page, listAnnouncementsAdmin);
societyRouter.post('/announcements', can('announcements'), validate({ body: announcementCreate }), createAnnouncement);
societyRouter.patch('/announcements/:id', can('announcements'), id, validate({ body: patchOf(announcementCreate) }), updateAnnouncement);
societyRouter.post('/announcements/:id/archive', can('announcements'), id, archiveAnnouncement);

societyRouter.get('/posts', can('community'), page, listPostsAdmin);
societyRouter.post('/posts', can('community'), validate({ body: postCreate }), createOfficialPost);
societyRouter.post('/posts/:id/moderate', can('community'), id, validate({ body: moderation }), moderatePost);
societyRouter.post('/comments/:id/moderate', can('community'), id, validate({ body: moderation }), moderateComment);
societyRouter.get('/content-reports', can('community'), page, listContentReports);
societyRouter.post('/content-reports/:id/dismiss', can('community'), id, dismissReport);
societyRouter.get('/polls', can('community'), page, listPollsAdmin);
societyRouter.post('/polls', can('community'), validate({ body: pollCreate }), createPoll);
societyRouter.post('/polls/:id/close', can('community'), id, closePoll);
societyRouter.get('/polls/:id', can('community'), id, getPollAdmin);
societyRouter.put('/polls/:id/result', can('community'), id, validate({ body: pollResult }), publishPollResult);
societyRouter.delete('/polls/:id', can('community'), id, deletePoll);

societyRouter.get('/facilities', can('facilities'), listFacilitiesAdmin);
societyRouter.post('/facilities', can('facilities'), validate({ body: facilityUpsert }), createFacility);
societyRouter.patch('/facilities/:id', can('facilities'), id, validate({ body: patchOf(facilityUpsert) }), updateFacility);
societyRouter.get('/bookings', can('facilities'), page, listBookingsAdmin);
societyRouter.post('/bookings/:id/decision', can('facilities'), id, validate({ body: bookingDecision }), decideBooking);
societyRouter.post('/bookings/:id/cancel', can('facilities'), id, reason, cancelBookingAdmin);

societyRouter.get('/service-requests', can('services'), page, listServiceRequestsAdmin);
societyRouter.post('/service-requests/:id/status', can('services'), id, validate({ body: serviceRequestUpdate }), updateServiceRequest);

societyRouter.get('/listings', can('listings'), page, listListingsAdmin);
societyRouter.post('/listings/property/:id/moderate', can('listings'), id, validate({ body: listingModeration }), moderateListing('property'));
societyRouter.post('/listings/marketplace/:id/moderate', can('listings'), id, validate({ body: listingModeration }), moderateListing('marketplace'));
societyRouter.post('/listings/service/:id/moderate', can('listings'), id, validate({ body: listingModeration }), moderateListing('service'));

societyRouter.get('/audit-logs', can('audit'), page, listAuditLogs);

// ---- finance ----
societyRouter.get('/charges', can('finance.read'), listCharges);
societyRouter.post('/charges', can('finance'), validate({ body: chargeUpsert }), createCharge);
societyRouter.patch('/charges/:id', can('finance'), id, validate({ body: patchOf(chargeUpsert) }), updateCharge);
societyRouter.get('/invoices', can('finance.read'), validate({ query: invoiceQuery }), listInvoices);
societyRouter.post('/invoices/generate', can('finance'), validate({ body: invoiceGenerate }), generate);
societyRouter.post('/invoices/reminders', can('finance'), sendReminders);
societyRouter.get('/invoices/:id', can('finance.read'), id, getInvoiceAdmin);
societyRouter.post('/invoices/:id/cancel', can('finance'), id, reason, cancel);
societyRouter.post('/invoices/:id/payments', can('finance'), id, validate({ body: offlinePayment }), recordPayment);
societyRouter.get('/payments', can('finance.read'), page, listPayments);
societyRouter.get('/payments/:id', can('finance.read'), id, getPaymentAdmin);
societyRouter.post('/payments/:id/reverse', can('finance'), id, reason, reversePayment);
societyRouter.post('/payments/:id/refund', can('finance'), id, validate({ body: refundRequest }), refundPayment);
societyRouter.get('/receipts/:id/pdf', can('finance.read'), id, receiptPdfAdmin);
societyRouter.get('/expenses', can('finance.read'), page, listExpenses);
societyRouter.post('/expenses', can('finance'), validate({ body: expenseCreate }), createExpense);
societyRouter.post('/expenses/:id/void', can('finance'), id, reason, voidExpense);
societyRouter.post('/income', can('finance'), validate({ body: otherIncome }), recordOtherIncome);
societyRouter.get('/ledger', can('finance.read'), page, listLedger);
societyRouter.post('/ledger/adjustments', can('finance'), validate({ body: adjustment }), postAdjustment);
societyRouter.post('/ledger/:id/reverse', can('finance'), id, reason, reverseEntry);
societyRouter.post('/ledger/opening-balance', can('finance'), validate({ body: openingBalance }), setOpeningBalance);
societyRouter.get('/reports', can('reports'), listReportTypes);
societyRouter.get('/reports/:type', can('reports'), validate({ query: reportQuery }), report);

// ======================= Master admin (platform owner) =======================
/** Personal data is masked by default in master-admin responses; the full value needs a logged "reveal". */
const maskPhone = (p) => (typeof p === 'string' && p.length >= 6 ? `${p.slice(0, 2)}${'•'.repeat(p.length - 4)}${p.slice(-2)}` : p);
const maskEmail = (e) => {
  if (typeof e !== 'string' || !e.includes('@')) return e;
  const at = e.lastIndexOf('@');
  return `${e.slice(0, Math.min(2, at))}•••${e.slice(at)}`;
};
const PERSON_KEYS = new Set(['user', 'users', 'raisedBy', 'author', 'owner', 'seller', 'payer', 'reporter', 'reportedBy', 'recordedBy', 'createdBy', 'assignedBy', 'actor', 'decidedBy', 'issuedTo', 'residents', 'resident', 'staffUser', 'provider', 'moderatedBy', 'addedBy', 'by', 'items']);
const maskPerson = (v) => {
  if (Array.isArray(v)) return v.map(maskPerson);
  if (!v || typeof v !== 'object') return v;
  const o = { ...v };
  if (typeof o.phone === 'string') o.phone = maskPhone(o.phone);
  if (typeof o.email === 'string') o.email = maskEmail(o.email);
  return o;
};
function maskTree(value) {
  if (Array.isArray(value)) return value.map(maskTree);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = PERSON_KEYS.has(k) ? maskPerson(maskTree(v)) : maskTree(v);
  return out;
}
/** Works on plain JSON (ids/dates already serialised), so Mongoose docs and ObjectIds are safe to pass. */
const maskPersonalData = (body) => maskTree(JSON.parse(JSON.stringify(body ?? null)));

const readActionReason = (req) => {
  let r = String(req.get('x-action-reason') || '');
  try {
    r = decodeURIComponent(r);
  } catch {
    /* keep raw */
  }
  r = r.trim().slice(0, 500);
  if (r.length < 3) throw new AppError(400, 'REASON_REQUIRED', 'Give a reason for this action (at least 3 characters).');
  return r;
};

/**
 * Lets the platform owner use every society-admin endpoint for ONE society, chosen by URL.
 * Same handlers, validation and state machines as society admins. Every write needs a reason and is audited.
 * Responses are passed through the personal-data mask.
 */
async function loadPlatformSociety(req, res, next) {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  // Permission first, so a sub-admin without access learns nothing about which societies exist.
  if (!platformAllows(req.user, write ? 'societies.manage' : 'societies.view')) throw forbidden("You don't have permission for this. Ask the platform owner.", 'PERMISSION_DENIED');
  if (!isObjectId(req.params.sid)) throw badRequest('Invalid society id');
  const society = await Society.findById(req.params.sid).lean();
  if (!society) throw notFound('Society');
  const why = write ? readActionReason(req) : undefined;
  req.platformSociety = true;
  req.society = society;
  req.societyId = society._id;
  req.staff = { role: 'admin', platform: true };
  const json = res.json.bind(res);
  res.json = (body) => json(maskPersonalData(body));
  if (write) {
    const path = req.originalUrl.split('/manage')[1]?.split('?')[0] || '/';
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      audit(req, { action: 'platform.society_action', society: society._id, targetType: 'Society', targetId: society._id, summary: `${req.method} ${path} — ${why}` }).catch(() => {});
    });
  }
  next();
}

const userCard = 'name phone email status lastLoginAt createdAt platformRole';

/** Members directory across all societies. */
async function listMembers(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (['pending', 'approved', 'rejected', 'suspended', 'cancelled'].includes(q.status)) filter.status = q.status;
  if (isObjectId(req.query.societyId)) filter.society = req.query.societyId;
  if (['owner', 'tenant', 'family'].includes(req.query.residentType)) filter.residentType = req.query.residentType;
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const [users, flats] = await Promise.all([
      User.find({ $or: [{ name: rx }, { phone: rx }, { email: rx }] }).select('_id').limit(1000).lean(),
      Flat.find({ number: q.q.toUpperCase(), ...(filter.society ? { society: filter.society } : {}) }).select('_id').limit(1000).lean(),
    ]);
    filter.$or = [{ user: { $in: users.map((u) => u._id) } }, { flat: { $in: flats.map((f) => f._id) } }];
  }
  const page = await pagedFind(SocietyMembership, filter, q, {
    sortable: ['createdAt', 'decidedAt'],
    populate: [{ path: 'user', select: userCard }, { path: 'society', select: 'name code city status' }, { path: 'building', select: 'name' }, { path: 'flat', select: 'number' }],
  });
  res.json(maskPersonalData(page));
}

/** Full 360° profile of one person. */
async function getUserProfile(req, res) {
  const user = await User.findById(req.valid.params.id).lean();
  if (!user) throw notFound('User');
  const uid = user._id;
  const [memberships, occupancies, staff, sessions, complaints, payments, invoices, bookings, posts, propertyListings, marketListings, serviceOffers, notifications, auditEntries] = await Promise.all([
    SocietyMembership.find({ user: uid }).sort({ createdAt: -1 }).populate('society', 'name code city status').populate('building', 'name').populate('flat', 'number').populate('decidedBy', 'name').lean(),
    PropertyOccupancy.find({ user: uid }).sort({ startDate: -1 }).populate('society', 'name').populate('flat', 'number').lean(),
    SocietyStaff.find({ user: uid }).populate('society', 'name code status').lean(),
    UserSession.find({ user: uid, revokedAt: null, expiresAt: { $gt: new Date() } }).select('client deviceName ip userAgent createdAt lastUsedAt expiresAt').sort({ lastUsedAt: -1 }).lean(),
    Complaint.find({ raisedBy: uid }).select('ticketNumber title status priority society createdAt').sort({ createdAt: -1 }).limit(20).populate('society', 'name').lean(),
    Payment.find({ payer: uid }).select('amountPaise status channel method society createdAt').sort({ createdAt: -1 }).limit(20).populate('society', 'name').lean(),
    SocietyMembership.distinct('flat', { user: uid, status: { $in: ['approved', 'suspended'] } }).then((flats) =>
      MaintenanceInvoice.find({ flat: { $in: flats }, active: true }).select('invoiceNumber period totalPaise paidPaise status dueDate society flat').sort({ period: -1 }).limit(24).populate('flat', 'number').lean({ virtuals: true }),
    ),
    FacilityBooking.find({ user: uid }).select('facility date start end status society').sort({ start: -1 }).limit(20).populate('facility', 'name').lean(),
    CommunityPost.countDocuments({ author: uid }),
    PropertyListing.countDocuments({ owner: uid }),
    MarketplaceListing.countDocuments({ seller: uid }),
    ServiceOffer.countDocuments({ provider: uid, moderationStatus: { $ne: "removed" } }),
    Notification.find({ user: uid }).select('type title createdAt readAt').sort({ createdAt: -1 }).limit(15).lean(),
    SocietyMembership.distinct('_id', { user: uid }).then((mids) =>
      AuditLog.find({ $or: [{ targetId: String(uid) }, { actor: uid }, { targetType: 'SocietyMembership', targetId: { $in: mids.map(String) } }] })
        .sort({ createdAt: -1 })
        .limit(40)
        .populate('actor', 'name')
        .lean(),
    ),
  ]);
  res.json(
    maskPersonalData({
      user,
      memberships,
      occupancies,
      staff,
      sessions,
      complaints,
      payments,
      invoices,
      bookings,
      counts: { posts, propertyListings, marketListings, serviceOffers },
      notifications,
      audit: auditEntries,
    }),
  );
}

/** Shows unmasked contact details; every reveal is written to the audit log with the reason. */
async function revealUser(req, res) {
  const user = await User.findById(req.valid.params.id).select('name phone email').lean();
  if (!user) throw notFound('User');
  await audit(req, { action: 'privacy.reveal', targetType: 'User', targetId: user._id, summary: req.valid.body.reason });
  res.json({ _id: user._id, name: user.name, phone: user.phone || null, email: user.email || null });
}

const notSelfOrOwner = async (req) => {
  if (String(req.valid.params.id) === String(req.user._id)) throw forbidden('Use your own account settings for your account');
  const u = await User.findById(req.valid.params.id);
  if (!u) throw notFound('User');
  if (isPlatformAdmin(u)) throw forbidden('Platform administrator accounts cannot be changed here');
  return u;
};

/** Owner sets a new password for a person (no SMS/OTP yet). All their devices are signed out. */
async function setUserPassword(req, res) {
  const u = await notSelfOrOwner(req);
  const { password, reason } = req.valid.body;
  validatePasswordStrength(password);
  u.passwordHash = await hashPassword(password);
  u.passwordChangedAt = new Date();
  u.failedLoginCount = 0;
  u.lockedUntil = undefined;
  if (u.status === 'pending_setup') u.status = 'active';
  await u.save();
  await revokeAllSessions(u._id, 'admin_password_set');
  await audit(req, { action: 'user.password_set_by_admin', targetType: 'User', targetId: u._id, summary: reason });
  res.json({ ok: true });
}

async function signOutUserEverywhere(req, res) {
  const u = await notSelfOrOwner(req);
  const { modifiedCount } = await UserSession.updateMany({ user: u._id, revokedAt: null }, { revokedAt: new Date(), revokedReason: 'admin_sign_out' });
  await audit(req, { action: 'user.signed_out_everywhere', targetType: 'User', targetId: u._id, summary: req.valid.body.reason });
  res.json({ ok: true, sessionsEnded: modifiedCount });
}

async function changeUserPhone(req, res) {
  const u = await notSelfOrOwner(req);
  const { phone: next, reason } = req.valid.body;
  if (u.phone === next) throw badRequest('This is already the account phone number');
  if (await User.exists({ phone: next, _id: { $ne: u._id } })) throw conflict('Another account already uses this mobile number');
  const previous = u.phone;
  u.phone = next;
  u.phoneVerifiedAt = undefined;
  await u.save();
  await revokeAllSessions(u._id, 'admin_phone_changed');
  await audit(req, { action: 'user.phone_changed', targetType: 'User', targetId: u._id, summary: reason, changes: { from: maskPhone(previous), to: maskPhone(next) } });
  res.json({ ok: true });
}

/** Move a live membership to another flat of the same society (keeps history in PropertyOccupancy). */
async function moveMembership(req, res) {
  const { flatId, residentType, reason } = req.valid.body;
  const m = await SocietyMembership.findById(req.valid.params.id).populate('flat', 'number').populate('building', 'name');
  if (!m) throw notFound('Membership');
  if (!['pending', 'approved', 'suspended'].includes(m.status)) throw badRequest(`Cannot move a ${m.status} membership`);
  const flat = await Flat.findOne({ _id: flatId, society: m.society, active: true }).populate('building', 'name');
  if (!flat) throw badRequest('Choose an active flat in the same society');
  if (String(flat._id) === String(m.flat._id) && (!residentType || residentType === m.residentType)) throw badRequest('Nothing to change');
  if (String(flat._id) !== String(m.flat._id) && (await SocietyMembership.exists({ user: m.user, flat: flat._id, live: true }))) throw conflict('This person already has a membership for that flat');
  const from = `${m.building?.name || ''} ${m.flat?.number || ''}`.trim();
  const kind = residentType || m.residentType;
  m.flat = flat._id;
  m.building = flat.building._id;
  m.residentType = kind;
  await m.save();
  if (m.status !== 'pending') {
    await PropertyOccupancy.updateMany({ membership: m._id, active: true }, { active: false, endDate: new Date() });
    await PropertyOccupancy.create({ society: m.society, flat: flat._id, user: m.user, membership: m._id, kind });
    await Flat.updateOne({ _id: flat._id, occupancy: 'vacant' }, { occupancy: kind === 'tenant' ? 'rented' : 'owner_occupied' });
  }
  await audit(req, { action: 'membership.moved', society: m.society, targetType: 'SocietyMembership', targetId: m._id, summary: `${from} → ${flat.building?.name || ''} ${flat.number} (${kind}): ${reason}` });
  notifyUsers([m.user], { society: m.society, type: 'membership', title: 'Your flat details were updated', body: `You are now listed at ${flat.building?.name || ''} ${flat.number}.`, route: 'Home' }).catch(() => {});
  res.json({ _id: m._id, flat: flat._id, building: flat.building._id, residentType: kind });
}

/** Platform dashboard: KPIs + trends + "needs attention" + top societies. */
async function masterOverview(req, res) {
  const now = new Date();
  const monthsBack = (n) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1));
  const since6 = monthsBack(5);
  const old3d = new Date(Date.now() - 3 * 86400_000);
  const old14d = new Date(Date.now() - 14 * 86400_000);
  const monthKey = { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: '+05:30' } };
  const [residentTrend, complaintTrend, resolvedTrend, collectionTrend, staleApplications, staleComplaints, societiesNoAdmin, bySize, byDues, byComplaints] = await Promise.all([
    User.aggregate([{ $match: { platformRole: 'user', createdAt: { $gte: since6 } } }, { $group: { _id: monthKey, n: { $sum: 1 } } }]),
    Complaint.aggregate([{ $match: { createdAt: { $gte: since6 } } }, { $group: { _id: monthKey, n: { $sum: 1 } } }]),
    Complaint.aggregate([{ $match: { status: { $in: ['resolved', 'closed'] }, updatedAt: { $gte: since6 } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$updatedAt', timezone: '+05:30' } }, n: { $sum: 1 } } }]),
    MaintenanceInvoice.aggregate([{ $match: { active: true, period: { $gte: istDay(since6).slice(0, 7) } } }, { $group: { _id: '$period', billed: { $sum: '$totalPaise' }, collected: { $sum: '$paidPaise' } } }]),
    SocietyRegistration.find({ status: { $in: ['submitted', 'under_review'] }, submittedAt: { $lte: old3d } }).select('societyName city referenceCode submittedAt status').sort({ submittedAt: 1 }).limit(10).lean(),
    Complaint.find({ status: { $in: ['pending', 'assigned', 'in_progress'] }, createdAt: { $lte: old14d } }).select('ticketNumber title status society createdAt').sort({ createdAt: 1 }).limit(10).populate('society', 'name').lean(),
    Society.aggregate([
      { $match: { status: 'active' } },
      { $lookup: { from: 'societystaffs', let: { s: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$society', '$$s'] }, { $eq: ['$role', 'admin'] }, { $eq: ['$status', 'active'] }] } } }, { $limit: 1 }], as: 'admins' } },
      { $match: { admins: { $size: 0 } } },
      { $project: { name: 1, code: 1, city: 1 } },
      { $limit: 10 },
    ]),
    SocietyMembership.aggregate([{ $match: { status: 'approved' } }, { $group: { _id: '$society', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    MaintenanceInvoice.aggregate([
      { $match: { active: true, status: { $in: ['unpaid', 'partially_paid'] } } },
      { $group: { _id: '$society', duePaise: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } }, billedPaise: { $sum: '$totalPaise' } } },
      { $sort: { duePaise: -1 } },
      { $limit: 10 },
    ]),
    Complaint.aggregate([{ $match: { status: { $in: ['pending', 'assigned', 'in_progress'] } } }, { $group: { _id: '$society', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
  ]);
  const ids = [...new Set([...bySize, ...byDues, ...byComplaints].map((x) => String(x._id)))];
  const names = Object.fromEntries((await Society.find({ _id: { $in: ids } }).select('name code city').lean()).map((s) => [String(s._id), s]));
  const named = (rows, field) => rows.map((r) => ({ society: names[String(r._id)] || { _id: r._id, name: 'Unknown' }, [field]: r[field] ?? r.n, ...(r.billedPaise !== undefined ? { billedPaise: r.billedPaise } : {}) }));
  const months = Array.from({ length: 6 }, (_, i) => istDay(monthsBack(5 - i)).slice(0, 7));
  const series = (rows, f = 'n') => months.map((m) => rows.find((r) => r._id === m)?.[f] || 0);
  res.json({
    months,
    trends: {
      newResidents: series(residentTrend),
      complaintsOpened: series(complaintTrend),
      complaintsResolved: series(resolvedTrend),
      billedPaise: series(collectionTrend, 'billed'),
      collectedPaise: series(collectionTrend, 'collected'),
    },
    attention: { staleApplications, staleComplaints, societiesWithoutAdmin: societiesNoAdmin },
    top: { bySize: named(bySize, 'residents'), byDues: named(byDues, 'duePaise'), byOpenComplaints: named(byComplaints, 'openComplaints') },
  });
}

const reasonedPassword = z.object({ password: z.string().min(10).max(200), reason: text(500, 3) });
const reasonedPhone = z.object({ phone, reason: text(500, 3) });
const membershipMove = z.object({ flatId: objectId, residentType: z.enum(['owner', 'tenant', 'family']).optional(), reason: text(500, 3) });

const subAdminPermissions = z.array(z.string().max(40)).max(60).transform(normalizePlatformPermissions);
const subAdminCreate = z.object({ name: text(120, 2), email, password: z.string().min(10).max(200), permissions: subAdminPermissions });
const subAdminUpdate = z.object({ name: text(120, 2).optional(), email: email.optional(), permissions: subAdminPermissions.optional() }).refine((b) => b.name !== undefined || b.email !== undefined || b.permissions !== undefined, 'Nothing to change');
const subAdminStatus = z.object({ status: z.enum(['active', 'disabled']) });
const subAdminPassword = z.object({ password: z.string().min(10).max(200) });

const presentSubAdmin = (u) => ({ _id: u._id, name: u.name, email: u.email, status: u.status, permissions: normalizePlatformPermissions(u.platformPermissions), lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt });

async function findSubAdmin(id) {
  const u = await User.findOne({ _id: id, platformRole: 'sub_admin' });
  if (!u) throw notFound('Partner');
  return u;
}

async function listSubAdmins(_req, res) {
  const items = await User.find({ platformRole: 'sub_admin' }).sort({ createdAt: -1 }).lean();
  res.json({ items: items.map(presentSubAdmin), catalogue: PLATFORM_PERMISSIONS });
}

async function createSubAdmin(req, res) {
  const { name, email: mail, password, permissions } = req.valid.body;
  if (!permissions.length) throw badRequest('Tick at least one permission');
  validatePasswordStrength(password);
  if (await User.exists({ email: mail })) throw conflict('This email already has an account. Use a different email for the partner.', 'EMAIL_TAKEN');
  const u = await User.create({ name, email: mail, passwordHash: await hashPassword(password), platformRole: 'sub_admin', platformPermissions: permissions, status: 'active' });
  await audit(req, { action: 'platform.subadmin_created', targetType: 'User', targetId: u._id, summary: `${mail} · ${permissions.join(', ')}` });
  res.status(201).json(presentSubAdmin(u));
}

async function updateSubAdmin(req, res) {
  const u = await findSubAdmin(req.valid.params.id);
  const { name, email: mail, permissions } = req.valid.body;
  if (permissions && !permissions.length) throw badRequest('Tick at least one permission (or disable the partner)');
  // New sign-in email (owner only): must be free; the partner is signed out everywhere and signs in with the new one.
  const oldEmail = u.email;
  const emailChanged = mail !== undefined && mail !== u.email;
  if (emailChanged && (await User.exists({ email: mail, _id: { $ne: u._id } }))) throw conflict('This email already has an account. Use a different email for the partner.', 'EMAIL_TAKEN');
  if (name !== undefined) u.name = name;
  if (emailChanged) u.email = mail;
  if (permissions) u.platformPermissions = permissions;
  await u.save();
  if (emailChanged) await revokeAllSessions(u._id, 'admin_email_changed');
  const summary = [emailChanged && `email ${oldEmail} → ${mail}`, permissions && permissions.join(', '), name !== undefined && 'name'].filter(Boolean).join(' · ');
  await audit(req, { action: 'platform.subadmin_updated', targetType: 'User', targetId: u._id, summary, changes: emailChanged ? { email: { from: oldEmail, to: mail } } : undefined });
  res.json({ ...presentSubAdmin(u), signedOut: emailChanged });
}

async function setSubAdminStatus(req, res) {
  const u = await findSubAdmin(req.valid.params.id);
  u.status = req.valid.body.status;
  await u.save();
  if (u.status === 'disabled') await revokeAllSessions(u._id, 'account_disabled');
  await audit(req, { action: `platform.subadmin_${u.status === 'disabled' ? 'disabled' : 'enabled'}`, targetType: 'User', targetId: u._id });
  res.json(presentSubAdmin(u));
}

async function setSubAdminPassword(req, res) {
  const u = await findSubAdmin(req.valid.params.id);
  validatePasswordStrength(req.valid.body.password);
  const withHash = await User.findById(u._id).select('+passwordHash');
  withHash.passwordHash = await hashPassword(req.valid.body.password);
  withHash.passwordChangedAt = new Date();
  withHash.failedLoginCount = 0;
  withHash.lockedUntil = undefined;
  await withHash.save();
  await revokeAllSessions(u._id, 'admin_reset');
  await audit(req, { action: 'platform.subadmin_password_set', targetType: 'User', targetId: u._id });
  res.json({ ok: true });
}

/** Super Admin routes. */
const platformRouter = Router();
platformRouter.use(authenticate, requireSuperAdmin);

// Every route names the Master Admin permission it needs (owner: all; sub-admins: what the owner ticked).
platformRouter.get('/overview', overview); // badge counts, filtered to the caller's permissions
platformRouter.get('/overview/insights', requirePlatformPerm('dashboard.view'), masterOverview);
// Society 360°: every society-admin endpoint, for the society in the URL (reason header required for writes).
// Permission (societies.view for reads, societies.manage for writes) is checked in loadPlatformSociety.
platformRouter.use('/societies/:sid/manage', loadPlatformSociety, societyRouter);
platformRouter.get('/members', requirePlatformPerm('members.view'), page, listMembers);
platformRouter.get('/users/:id/profile', requirePlatformPerm('members.view'), id, getUserProfile);
platformRouter.post('/users/:id/reveal', requirePlatformPerm('members.manage'), id, reason, revealUser);
platformRouter.post('/users/:id/password', requirePlatformPerm('members.manage'), id, validate({ body: reasonedPassword }), setUserPassword);
platformRouter.post('/users/:id/sign-out-all', requirePlatformPerm('members.manage'), id, reason, signOutUserEverywhere);
platformRouter.post('/users/:id/phone', requirePlatformPerm('members.manage'), id, validate({ body: reasonedPhone }), changeUserPhone);
platformRouter.post('/memberships/:id/move', requirePlatformPerm('members.manage'), id, validate({ body: membershipMove }), moveMembership);
platformRouter.get('/society-registrations', requirePlatformPerm('applications.view'), page, listRegistrations);
platformRouter.post('/society-registrations', requirePlatformPerm('onboarding.manage'), validate({ body: platformRegistration }), createPlatformRegistration);
platformRouter.post('/society-registrations/uploads', requirePlatformPerm('onboarding.manage'), drainUnreadBody, uploadLimiter, uploadMiddleware, uploadPlatformRegistrationDocument);
platformRouter.get('/my-society-registrations', requirePlatformPerm('onboarding.view'), page, listMyRegistrations);
platformRouter.get('/society-registrations/:id', requirePlatformPerm('applications.view'), id, getRegistration);
platformRouter.post('/society-registrations/:id/review', requirePlatformPerm('applications.manage'), id, markUnderReview);
platformRouter.post('/society-registrations/:id/approve', requirePlatformPerm('applications.manage'), id, validate({ body: decision }), approveRegistration);
platformRouter.post('/society-registrations/:id/reject', requirePlatformPerm('applications.manage'), id, reason, rejectRegistration);

platformRouter.get('/societies', requirePlatformPerm('societies.view'), page, listSocieties);
platformRouter.get('/societies/:id', requirePlatformPerm('societies.view'), id, getSociety);
platformRouter.post('/societies/:id/suspend', requirePlatformPerm('societies.manage'), id, reason, setSocietyStatus('suspended'));
platformRouter.post('/societies/:id/reactivate', requirePlatformPerm('societies.manage'), id, validate({ body: decision }), setSocietyStatus('active'));
platformRouter.patch('/societies/:id/payments', requirePlatformPerm('societies.manage'), id, validate({ body: societyPayments }), updateSocietyPayments);
platformRouter.post('/societies/uploads', requirePlatformPerm('societies.manage'), drainUnreadBody, uploadLimiter, uploadMiddleware, societyKycUpload);
platformRouter.get('/societies/:id/payout-kyc', requirePlatformPerm('societies.view'), id, getSocietyPayoutKyc);
platformRouter.put('/societies/:id/payout-kyc', requirePlatformPerm('societies.manage'), id, validate({ body: societyPayoutKycBody }), saveSocietyPayoutKyc);
platformRouter.post('/societies/:id/payout', requireOwner, id, syncSocietyPayout);
platformRouter.post('/societies/:id/admins', requirePlatformPerm('societies.manage'), id, validate({ body: adminCreate }), addSocietyAdmin);
platformRouter.post('/staff/:id/reset-link', requirePlatformPerm('societies.manage'), id, issueStaffSetupLink);

platformRouter.get('/users', requirePlatformPerm('accounts.view'), page, listUsers);
platformRouter.post('/users/:id/:status', requirePlatformPerm('accounts.manage'), id, validate({ body: decision }), setUserStatus);

platformRouter.get('/listings', requirePlatformPerm('listings.view'), page, listAllListings);
platformRouter.post('/listings/property/:id/moderate', requirePlatformPerm('listings.manage'), id, validate({ body: listingModeration }), moderateAnyListing('property'));
platformRouter.post('/listings/marketplace/:id/moderate', requirePlatformPerm('listings.manage'), id, validate({ body: listingModeration }), moderateAnyListing('marketplace'));
platformRouter.post('/listings/service/:id/moderate', requirePlatformPerm('listings.manage'), id, validate({ body: listingModeration }), moderateAnyListing('service'));
platformRouter.post('/listings/product/:id/moderate', requirePlatformPerm('listings.manage'), id, validate({ body: listingModeration }), moderateAnyListing('product'));
platformRouter.get('/content-reports', requirePlatformPerm('reports.view'), page, listAllReports);

platformRouter.get('/categories', requirePlatformPerm('categories.view'), listCategories);
platformRouter.post('/categories', requirePlatformPerm('categories.manage'), validate({ body: categoryUpsert }), createCategory);
platformRouter.patch('/categories/:id', requirePlatformPerm('categories.manage'), id, validate({ body: patchOf(categoryUpsert) }), updateCategory);
platformRouter.delete('/categories/:id', requirePlatformPerm('categories.manage'), id, deleteCategory);

platformRouter.get('/announcements', requirePlatformPerm('announcements.view'), page, listPlatformAnnouncements);
platformRouter.post('/announcements', requirePlatformPerm('announcements.manage'), validate({ body: announcementCreate }), createPlatformAnnouncement);
platformRouter.post('/announcements/:id/archive', requirePlatformPerm('announcements.manage'), id, archivePlatformAnnouncement);

platformRouter.get('/settings', requirePlatformPerm('settings.view'), listSettings);
platformRouter.put('/settings/:key', requirePlatformPerm('settings.manage'), validate({ body: platformSetting$1 }), updateSetting);
platformRouter.get('/audit-logs', requirePlatformPerm('audit.view'), page, listAudit);
platformRouter.get('/payments', requirePlatformPerm('payments.view'), page, listPaymentsPlatform);

// ======================= Sub-admin earnings (skills/subadmin-earnings) =======================
/** Routes only a sub-admin uses (their own wallet). The owner sees every wallet through owner-only routes. */
function requireSubAdmin(req, _res, next) {
  if (req.user?.platformRole !== 'sub_admin') throw forbidden('Only partners have an earnings wallet.', 'SUB_ADMIN_ONLY');
  next();
}

const subAdminShareBody = z.object({ sharePercent: percent2 }).strict();
const withdrawalBody = z
  .object({
    amountPaise: z.number().int('Amount must be whole paise').min(100, 'The smallest withdrawal is ₹1'),
    method: z.enum(['bank', 'upi']),
    accountHolder: optText(120),
    accountNumber: z.string().transform(digitsOnly).refine((v) => /^\d{9,18}$/.test(v), 'Enter a valid bank account number (9 to 18 digits)').optional(),
    ifsc: z.string().trim().toUpperCase().regex(IFSC_RX, 'Enter a valid IFSC, e.g. SBIN0001234').optional(),
    upiId: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/, 'Enter a valid UPI ID, e.g. name@okaxis').optional(),
    note: optText(300),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.method === 'upi' && !v.upiId) ctx.addIssue({ code: 'custom', path: ['upiId'], message: 'Enter your UPI ID' });
    if (v.method === 'bank') {
      if (!v.accountHolder || v.accountHolder.length < 2) ctx.addIssue({ code: 'custom', path: ['accountHolder'], message: 'Enter the account holder name' });
      if (!v.accountNumber) ctx.addIssue({ code: 'custom', path: ['accountNumber'], message: 'Enter the bank account number' });
      if (!v.ifsc) ctx.addIssue({ code: 'custom', path: ['ifsc'], message: 'Enter the IFSC' });
    }
  });
const payoutDecisionBody = z
  .object({ decision: z.enum(['paid', 'rejected']), reference: optText(100), note: optText(300) })
  .strict()
  .superRefine((v, ctx) => {
    if (v.decision === 'paid' && !v.reference) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Enter the bank / UPI transaction reference (UTR)' });
    if (v.decision === 'rejected' && !v.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Tell the partner why' });
  });

/** Wallet = shares on payments still paid (a refund drops the share) − withdrawals paid; open request is held back. */
async function subAdminWallet(uid) {
  const id = oid(uid);
  const match = { $match: { 'payment.subAdmin': id, 'payment.status': 'paid' } };
  const group = { $group: { _id: null, n: { $sum: 1 }, share: { $sum: { $ifNull: ['$payment.subAdminSharePaise', 0] } } } };
  const [b, o, w] = await Promise.all([
    ServiceBooking.aggregate([match, group]),
    ProductOrder.aggregate([match, group]),
    SubAdminPayout.aggregate([{ $match: { subAdmin: id, status: { $in: ['requested', 'paid'] } } }, { $group: { _id: '$status', sum: { $sum: '$amountPaise' } } }]),
  ]);
  const earnedPaise = (b[0]?.share || 0) + (o[0]?.share || 0);
  const paidOutPaise = w.find((x) => x._id === 'paid')?.sum || 0;
  const requestedPaise = w.find((x) => x._id === 'requested')?.sum || 0;
  return { earnedPaise, paidOutPaise, requestedPaise, balancePaise: earnedPaise - paidOutPaise, availablePaise: Math.max(0, earnedPaise - paidOutPaise - requestedPaise), paidJobs: (b[0]?.n || 0) + (o[0]?.n || 0) };
}

const presentWithdrawal = (p, { reveal = false } = {}) => ({
  _id: p._id,
  amountPaise: p.amountPaise,
  status: p.status,
  payTo: {
    method: p.payTo?.method,
    accountHolder: p.payTo?.accountHolder || null,
    accountLast4: p.payTo?.accountLast4 || null,
    ifsc: p.payTo?.ifsc || null,
    upiId: p.payTo?.upiId || null,
    // Only the owner, only while the request is open: the full number is needed to make the transfer.
    ...(reveal && p.payTo?.accountEnc ? { accountNumber: decryptKyc(p.payTo.accountEnc) } : {}),
  },
  note: p.note || null,
  reference: p.reference || null,
  decisionNote: p.decisionNote || null,
  decidedAt: p.decidedAt || null,
  createdAt: p.createdAt,
  ...(p.subAdmin?.name !== undefined ? { subAdmin: { _id: p.subAdmin._id, name: p.subAdmin.name || null, email: p.subAdmin.email || null } } : {}),
});

/** Wallet, vendors this sub-admin added (with the owner's share %), recent paid jobs and withdrawals. */
async function subAdminEarningsPayload(uid) {
  const id = oid(uid);
  const pick = 'vendor payment.paidAt payment.netToPlatformPaise payment.subAdminShareBps payment.subAdminSharePaise';
  const [wallet, profiles, jobs, orders, withdrawals] = await Promise.all([
    subAdminWallet(id),
    VendorProfile.find({ createdBy: id }).select('user businessName shopName subAdminShareBps kycStatus').populate('user', 'name').sort({ createdAt: -1 }).limit(200).lean(),
    ServiceBooking.find({ 'payment.subAdmin': id, 'payment.status': 'paid' }).select(`offerTitle ${pick}`).populate('vendor', 'name').sort({ 'payment.paidAt': -1 }).limit(50).lean(),
    ProductOrder.find({ 'payment.subAdmin': id, 'payment.status': 'paid' }).select(`title orderNumber ${pick}`).populate('vendor', 'name').sort({ 'payment.paidAt': -1 }).limit(50).lean(),
    SubAdminPayout.find({ subAdmin: id }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  const item = (kind, x) => ({ kind, _id: x._id, title: kind === 'order' ? `${x.title} · ${x.orderNumber}` : x.offerTitle, vendor: { _id: x.vendor?._id, name: x.vendor?.name || null }, paidAt: x.payment.paidAt, netToPlatformPaise: x.payment.netToPlatformPaise || 0, sharePercent: (x.payment.subAdminShareBps || 0) / 100, sharePaise: x.payment.subAdminSharePaise || 0 });
  const items = [...jobs.map((x) => item('booking', x)), ...orders.map((x) => item('order', x))].sort((a, b) => new Date(b.paidAt) - new Date(a.paidAt)).slice(0, 50);
  return {
    wallet,
    vendors: profiles.map((p) => ({ _id: p.user?._id, name: p.user?.name || null, businessName: p.shopName || p.businessName || null, kycStatus: p.kycStatus || null, sharePercent: (p.subAdminShareBps || 0) / 100 })),
    items,
    withdrawals: withdrawals.map((w) => presentWithdrawal(w)),
  };
}

async function myEarnings(req, res) {
  res.json(await subAdminEarningsPayload(req.user._id));
}

async function subAdminEarningsForOwner(req, res) {
  const u = await User.findOne({ _id: req.valid.params.id, platformRole: 'sub_admin' }).select('name email').lean();
  if (!u) throw notFound('Partner');
  res.json({ subAdmin: { _id: u._id, name: u.name, email: u.email }, ...(await subAdminEarningsPayload(u._id)) });
}

async function requestWithdrawal(req, res) {
  const b = req.valid.body;
  if (b.method === 'bank' && !env.kycKey) throw unavailable('Bank withdrawals are not set up on this server yet (KYC_ENCRYPTION_KEY). Use UPI.', 'KYC_UNAVAILABLE');
  const wallet = await subAdminWallet(req.user._id);
  if (wallet.requestedPaise > 0) throw conflict('You already have a withdrawal waiting for the owner. Wait until it is paid or rejected.', 'WITHDRAWAL_OPEN');
  if (b.amountPaise > wallet.availablePaise) throw badRequest(`You can withdraw up to ${formatINR(wallet.availablePaise)}.`);
  const payTo =
    b.method === 'upi'
      ? { method: 'upi', upiId: b.upiId }
      : { method: 'bank', accountHolder: b.accountHolder, accountEnc: encryptKyc(b.accountNumber), accountLast4: b.accountNumber.slice(-4), ifsc: b.ifsc };
  let w;
  try {
    w = await SubAdminPayout.create({ subAdmin: req.user._id, amountPaise: b.amountPaise, payTo, note: b.note });
  } catch (err) {
    if (err?.code === 11000) throw conflict('You already have a withdrawal waiting for the owner.', 'WITHDRAWAL_OPEN');
    throw err;
  }
  await audit(req, { action: 'platform.subadmin_withdrawal_requested', targetType: 'SubAdminPayout', targetId: w._id, summary: `${formatINR(b.amountPaise)} to ${b.method === 'upi' ? b.upiId : `a/c ••${payTo.accountLast4}`}` });
  res.status(201).json(presentWithdrawal(w.toObject()));
}

/** Owner: every withdrawal request (open ones first by default) + each sub-admin's wallet. */
async function listSubAdminPayouts(req, res) {
  const filter = ['requested', 'paid', 'rejected'].includes(req.query.status) ? { status: req.query.status } : {};
  const [pageRes, subs] = await Promise.all([
    pagedFind(SubAdminPayout, filter, req.valid.query, { select: '+payTo.accountEnc', populate: [{ path: 'subAdmin', select: 'name email' }] }),
    User.find({ platformRole: 'sub_admin' }).select('name email status').sort({ name: 1 }).lean(),
  ]);
  const wallets = await Promise.all(subs.map((s) => subAdminWallet(s._id)));
  res.json({
    ...pageRes,
    items: pageRes.items.map((p) => presentWithdrawal(p, { reveal: p.status === 'requested' })),
    subAdmins: subs.map((s, i) => ({ _id: s._id, name: s.name || null, email: s.email, status: s.status, ...wallets[i] })),
  });
}

/** Owner paid the sub-admin outside NIVASA (or refuses). Paid = the amount leaves the wallet. One decision, never edited. */
async function decideSubAdminPayout(req, res) {
  const { decision, reference, note } = req.valid.body;
  const w = await SubAdminPayout.findOneAndUpdate(
    { _id: req.valid.params.id, status: 'requested' },
    { $set: { status: decision, reference: decision === 'paid' ? reference : undefined, decisionNote: note, decidedBy: req.user._id, decidedAt: new Date() } },
    { returnDocument: 'after' },
  )
    .populate('subAdmin', 'name email')
    .lean();
  if (!w) throw conflict('This withdrawal was already decided — refresh the list.', 'INVALID_TRANSITION');
  await audit(req, { action: `platform.subadmin_payout_${decision}`, targetType: 'SubAdminPayout', targetId: w._id, summary: `${formatINR(w.amountPaise)} · ${w.subAdmin?.email || ''}${decision === 'paid' ? ` · ref ${reference}` : ` · ${note}`}` });
  res.json(presentWithdrawal(w));
}

/** Owner sets the share of NIVASA's net that the sub-admin who added this vendor earns on future payments. */
async function setVendorSubAdminShare(req, res) {
  const user = await vendorUser(req.valid.params.id);
  const p = await VendorProfile.findOne({ user: user._id }).select('createdBy subAdminShareBps').lean();
  const creator = p?.createdBy ? await User.findOne({ _id: p.createdBy, platformRole: 'sub_admin' }).select('name').lean() : null;
  if (!creator) throw conflict('This vendor was not added by a partner, so there is no partner share to set.', 'NOT_ADDED_BY_SUBADMIN');
  const bps = Math.round(req.valid.body.sharePercent * 100);
  await VendorProfile.updateOne({ _id: p._id }, { $set: { subAdminShareBps: bps } });
  await audit(req, { action: 'platform.vendor_subadmin_share', targetType: 'User', targetId: user._id, summary: `${creator.name || 'Partner'} gets ${bps / 100}% of NIVASA's net`, changes: { before: (p.subAdminShareBps || 0) / 100, after: bps / 100 } });
  res.json({ subAdminShare: { subAdmin: { _id: creator._id, name: creator.name || null }, sharePercent: bps / 100 } });
}

// ======================= Partner visits (skills/partner-visits) =======================
/** "My visits" is for Partners (every Partner, no permission needed); the owner uses Partner visits (area visits). */
function requirePartner(req, _res, next) {
  if (req.user?.platformRole !== 'sub_admin') throw forbidden('Visits are recorded by partners. Use Partner visits to see and assign them.', 'SUB_ADMIN_ONLY');
  next();
}
const visitStatus = z.enum(['assigned', 'visited', 'cancelled']);
const visitListQuery = pageQuery.extend({ status: visitStatus.optional(), partner: objectId.optional() });
const myVisitQuery = pageQuery.extend({ status: visitStatus.optional() });
// Where the Partner is right now (GPS), how sure the phone is, and what happened.
const visitReport = {
  location: geoInput,
  accuracyM: z.number().min(0).max(100000).optional(),
  outcome: z.enum(VISIT_OUTCOMES, { error: 'Choose what happened at the visit' }),
  note: optText(1000),
};
const visitReportCheck = (v, ctx) => {
  if (v.outcome === 'other' && !v.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Write a short note about what happened' });
};
const myVisitBody = z.object({ societyName: text(120, 2), address: optText(300), ...visitReport }).strict().superRefine(visitReportCheck);
const visitDoneBody = z.object(visitReport).strict().superRefine(visitReportCheck);
const visitAssignBody = z.object({ partnerId: objectId, societyName: text(120, 2), address: optText(300), location: geoInput.optional(), instructions: optText(500), dueDate: date.optional() }).strict();
const visitEditBody = z
  .object({ partnerId: objectId.optional(), societyName: text(120, 2).optional(), address: optText(300).nullable().optional(), location: geoInput.nullable().optional(), instructions: optText(500).nullable().optional(), dueDate: date.nullable().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
const visitCancelBody = z.object({ reason: optText(300) }).strict();

const OUTCOME_LABEL = { interested: 'Interested', not_interested: 'Not interested', follow_up: 'Follow up later', not_available: 'Nobody available', other: 'Other' };
const geoOut = (point, label) => (Array.isArray(point?.coordinates) && point.coordinates.length === 2 ? { lat: point.coordinates[1], lng: point.coordinates[0], label: label || null } : null);
const personOut = (u) => (u && typeof u === 'object' && u._id ? { _id: u._id, name: u.name, email: u.email } : u ? { _id: u } : null);
// ---------- Partner dashboard (owner only): insights + per-partner table + reports ----------
const INSIGHT_RANGES = ['today', '7d', '30d', '90d', 'all', 'custom'];
const partnerInsightsQuery = z
  .object({
    range: z.enum(INSIGHT_RANGES).default('30d'),
    from: date.optional(),
    to: date.optional(),
    details: z.enum(['0', '1']).optional(),
    partner: objectId.optional(), // one partner only (the per-partner report)
  })
  .refine((q) => q.range !== 'custom' || (q.from && q.to && q.from <= q.to), { message: 'Choose a from and to date (from on or before to)', path: ['from'] });
const istStart = (d) => new Date(`${d}T00:00:00+05:30`);
const addDays = (d, n) => istDay(new Date(istStart(d).getTime() + n * 86400000));

/** IST date range for a preset: { key, from, to (inclusive YYYY-MM-DD, null for all), start, end (Date, exclusive) }. */
function insightRange({ range, from, to }) {
  const today = istDay();
  const days = { today: 1, '7d': 7, '30d': 30, '90d': 90 }[range];
  if (range === 'all') return { key: range, from: null, to: today, start: null, end: istStart(addDays(today, 1)) };
  const f = range === 'custom' ? from : addDays(today, 1 - days);
  const t = range === 'custom' ? to : today;
  return { key: range, from: f, to: t, start: istStart(f), end: istStart(addDays(t, 1)) };
}

async function partnerInsights(req, res) {
  const q = req.valid.query;
  const r = insightRange(q);
  const today = istDay();
  const todayStart = istStart(today);
  const inRange = (field) => (r.start ? { [field]: { $gte: r.start, $lt: r.end } } : { [field]: { $lt: r.end } });
  // Daily chart: the range's days (at least 14, at most 92; "all" → last 30).
  const span = r.start ? Math.round((r.end - r.start) / 86400000) : 30;
  const chartDays = Math.min(92, Math.max(14, span));
  const chartFrom = addDays(r.to, 1 - chartDays);
  const partners = await User.find({ platformRole: 'sub_admin', ...(q.partner ? { _id: q.partner } : {}) }).select('name email phone status platformPermissions lastLoginAt createdAt').sort({ name: 1 }).lean();
  if (q.partner && !partners.length) throw notFound('Partner');
  const ids = partners.map((p) => p._id);
  const byPartner = (rows) => Object.fromEntries(rows.map((x) => [String(x._id), x]));
  const visitedGroup = {
    _id: '$partner',
    visited: { $sum: 1 },
    self: { $sum: { $cond: [{ $ifNull: ['$assignedBy', false] }, 0, 1] } },
    ...Object.fromEntries(VISIT_OUTCOMES.map((o) => [o, { $sum: { $cond: [{ $eq: ['$outcome', o] }, 1, 0] } }])),
    far: { $sum: { $cond: [{ $gt: ['$distanceM', 500] }, 1, 0] } },
    distSum: { $sum: { $ifNull: ['$distanceM', 0] } },
    distN: { $sum: { $cond: [{ $ifNull: ['$distanceM', false] }, 1, 0] } },
    last: { $max: '$visitedAt' },
  };
  const [visitedRange, visitedToday, openRows, cancelledRange, assignedRange, lastVisits, regs, vendors, daily, wallets] = await Promise.all([
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, status: 'visited', ...inRange('visitedAt') } }, { $group: visitedGroup }]),
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, status: 'visited', visitedAt: { $gte: todayStart } } }, { $group: { _id: '$partner', n: { $sum: 1 } } }]),
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, status: 'assigned' } }, { $group: { _id: '$partner', open: { $sum: 1 }, overdue: { $sum: { $cond: [{ $and: [{ $ifNull: ['$dueDate', false] }, { $lt: ['$dueDate', today] }] }, 1, 0] } } } }]),
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, status: 'cancelled', ...inRange('cancelledAt') } }, { $group: { _id: '$partner', n: { $sum: 1 } } }]),
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, assignedBy: { $ne: null }, ...inRange('createdAt') } }, { $group: { _id: '$partner', n: { $sum: 1 } } }]),
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, status: 'visited' } }, { $sort: { visitedAt: -1 } }, { $group: { _id: '$partner', societyName: { $first: '$societyName' }, outcome: { $first: '$outcome' }, at: { $first: '$visitedAt' } } }]),
    SocietyRegistration.aggregate([{ $match: { submittedBy: { $in: ids }, ...inRange('createdAt') } }, { $group: { _id: '$submittedBy', added: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } }, rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } } } }]),
    VendorProfile.aggregate([{ $match: { createdBy: { $in: ids }, ...inRange('createdAt') } }, { $group: { _id: '$createdBy', added: { $sum: 1 }, kycApproved: { $sum: { $cond: [{ $eq: ['$kycStatus', 'approved'] }, 1, 0] } } } }]),
    PartnerVisit.aggregate([
      { $match: { partner: { $in: ids }, status: 'visited', visitedAt: { $gte: istStart(chartFrom), $lt: r.end } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$visitedAt', timezone: '+05:30' } }, visits: { $sum: 1 }, partners: { $addToSet: '$partner' }, interested: { $sum: { $cond: [{ $eq: ['$outcome', 'interested'] }, 1, 0] } } } },
    ]),
    Promise.all(ids.map((id) => subAdminWallet(id))),
  ]);
  const V = byPartner(visitedRange), VT = byPartner(visitedToday), O = byPartner(openRows), C = byPartner(cancelledRange), A = byPartner(assignedRange), L = byPartner(lastVisits), R = byPartner(regs), VE = byPartner(vendors);
  const rows = partners.map((p, i) => {
    const k = String(p._id);
    const v = V[k] || {};
    const w = wallets[i];
    return {
      _id: p._id,
      name: p.name,
      email: p.email,
      phone: p.phone || null,
      status: p.status,
      permissions: normalizePlatformPermissions(p.platformPermissions).length,
      lastLoginAt: p.lastLoginAt || null,
      joinedAt: p.createdAt,
      visits: {
        today: VT[k]?.n || 0,
        visited: v.visited || 0,
        selfLogged: v.self || 0,
        fromAssigned: (v.visited || 0) - (v.self || 0),
        assigned: A[k]?.n || 0,
        open: O[k]?.open || 0,
        overdue: O[k]?.overdue || 0,
        cancelled: C[k]?.n || 0,
        outcomes: Object.fromEntries(VISIT_OUTCOMES.map((o) => [o, v[o] || 0])),
        far: v.far || 0,
        avgDistanceM: v.distN ? Math.round(v.distSum / v.distN) : null,
        lastVisitAt: L[k]?.at || null,
        lastSociety: L[k]?.societyName || null,
        lastOutcome: L[k]?.outcome || null,
      },
      societies: { added: R[k]?.added || 0, approved: R[k]?.approved || 0, rejected: R[k]?.rejected || 0, pending: (R[k]?.added || 0) - (R[k]?.approved || 0) - (R[k]?.rejected || 0) },
      vendors: { added: VE[k]?.added || 0, kycApproved: VE[k]?.kycApproved || 0 },
      earnings: { earnedPaise: w.earnedPaise, paidOutPaise: w.paidOutPaise, balancePaise: w.balancePaise, paidJobs: w.paidJobs },
    };
  });
  const sum = (f) => rows.reduce((a, x) => a + f(x), 0);
  const D = Object.fromEntries(daily.map((d) => [d._id, d]));
  const series = Array.from({ length: chartDays }, (_, i) => {
    const day = addDays(chartFrom, i);
    return { date: day, visits: D[day]?.visits || 0, partners: D[day]?.partners?.length || 0, interested: D[day]?.interested || 0 };
  });
  const payload = {
    range: { key: r.key, from: r.from, to: r.to },
    generatedAt: new Date(),
    summary: {
      partners: rows.length,
      active: rows.filter((x) => x.status === 'active').length,
      disabled: rows.filter((x) => x.status !== 'active').length,
      visitsToday: sum((x) => x.visits.today),
      partnersVisitingToday: rows.filter((x) => x.visits.today > 0).length,
      visited: sum((x) => x.visits.visited),
      partnersWithVisits: rows.filter((x) => x.visits.visited > 0).length,
      open: sum((x) => x.visits.open),
      overdue: sum((x) => x.visits.overdue),
      cancelled: sum((x) => x.visits.cancelled),
      outcomes: Object.fromEntries(VISIT_OUTCOMES.map((o) => [o, sum((x) => x.visits.outcomes[o])])),
      far: sum((x) => x.visits.far),
      societiesAdded: sum((x) => x.societies.added),
      societiesApproved: sum((x) => x.societies.approved),
      vendorsAdded: sum((x) => x.vendors.added),
      earnedPaise: sum((x) => x.earnings.earnedPaise),
      balancePaise: sum((x) => x.earnings.balancePaise),
    },
    daily: series,
    partners: rows,
  };
  if (q.details === '1') {
    // Every visit in the range (for the downloadable report), newest first; capped.
    const list = await PartnerVisit.find({ partner: { $in: ids }, $or: [inRange('visitedAt'), { status: { $ne: 'visited' }, ...inRange('createdAt') }] })
      .sort({ createdAt: -1 })
      .limit(5000)
      .populate('partner', 'name email')
      .populate('assignedBy', 'name')
      .lean();
    payload.visits = list.map((v) => ({
      partner: v.partner?.name || null,
      partnerEmail: v.partner?.email || null,
      societyName: v.societyName,
      address: v.address || null,
      status: v.status,
      source: v.assignedBy ? 'assigned' : 'self',
      assignedBy: v.assignedBy?.name || null,
      dueDate: v.dueDate || null,
      visitedAt: v.visitedAt || null,
      outcome: v.outcome || null,
      note: v.note || null,
      distanceM: v.distanceM ?? null,
      accuracyM: v.accuracyM ?? null,
      visitLat: v.visitLocation?.coordinates?.[1] ?? null,
      visitLng: v.visitLocation?.coordinates?.[0] ?? null,
      cancelReason: v.cancelReason || null,
      createdAt: v.createdAt,
    }));
    payload.visitsCapped = list.length === 5000;
    // Societies each partner registered ("Add society") in the range, with their contact details and status.
    const regList = await SocietyRegistration.find({ submittedBy: { $in: ids }, ...inRange('createdAt') })
      .sort({ createdAt: -1 })
      .limit(5000)
      .select('societyName addressLine area city state pincode phone email totalUnits status representative location locationLabel submittedAt reviewedAt decisionReason submittedBy createdAt referenceCode')
      .populate('submittedBy', 'name email')
      .lean();
    payload.registrations = regList.map((g) => ({
      partner: g.submittedBy?.name || null,
      partnerEmail: g.submittedBy?.email || null,
      referenceCode: g.referenceCode,
      societyName: g.societyName,
      address: [g.addressLine, g.area, g.city, g.state, g.pincode].filter(Boolean).join(', ') || null,
      city: g.city || null,
      pincode: g.pincode || null,
      phone: g.phone || null,
      email: g.email || null,
      totalUnits: g.totalUnits ?? null,
      contactName: g.representative?.name || null,
      contactDesignation: g.representative?.designation || null,
      contactPhone: g.representative?.phone || null,
      contactEmail: g.representative?.email || null,
      lat: g.location?.coordinates?.[1] ?? null,
      lng: g.location?.coordinates?.[0] ?? null,
      locationLabel: g.locationLabel || null,
      status: g.status,
      decisionReason: g.decisionReason || null,
      createdAt: g.createdAt,
      reviewedAt: g.reviewedAt || null,
    }));
    payload.registrationsCapped = regList.length === 5000;
  }
  res.json(payload);
}

function presentVisit(v) {
  return {
    _id: v._id,
    status: v.status,
    source: v.assignedBy ? 'assigned' : 'self',
    partner: personOut(v.partner),
    societyName: v.societyName,
    address: v.address || null,
    location: geoOut(v.location, v.locationLabel),
    instructions: v.instructions || null,
    dueDate: v.dueDate || null,
    assignedBy: personOut(v.assignedBy),
    visitedAt: v.visitedAt || null,
    visitLocation: geoOut(v.visitLocation, v.visitLocationLabel),
    accuracyM: v.accuracyM ?? null,
    distanceM: v.distanceM ?? null,
    outcome: v.outcome || null,
    outcomeLabel: v.outcome ? OUTCOME_LABEL[v.outcome] : null,
    note: v.note || null,
    cancelledAt: v.cancelledAt || null,
    cancelReason: v.cancelReason || null,
    createdAt: v.createdAt,
  };
}
const VISIT_POPULATE = [{ path: 'partner', select: 'name email' }, { path: 'assignedBy', select: 'name email' }];
const loadVisit = async (id) => presentVisit(await PartnerVisit.findById(id).populate(VISIT_POPULATE).lean());
/** Fields recorded when a visit is marked visited (GPS spot, accuracy, outcome, note, distance from the plan). */
function visitReportFields(b, planned) {
  const distanceM = planned?.coordinates?.length === 2 ? Math.round(haversineKm(planned.coordinates[1], planned.coordinates[0], b.location.lat, b.location.lng) * 1000) : undefined;
  return {
    status: 'visited',
    visitedAt: new Date(),
    visitLocation: toGeoPoint(b.location),
    ...(b.location.label ? { visitLocationLabel: b.location.label } : {}),
    ...(b.accuracyM !== undefined ? { accuracyM: Math.round(b.accuracyM) } : {}),
    ...(distanceM !== undefined ? { distanceM } : {}),
    outcome: b.outcome,
    ...(b.note ? { note: b.note } : {}),
  };
}
const activePartner = async (id) => {
  const u = await User.findOne({ _id: id, platformRole: 'sub_admin' }).select('name email status').lean();
  if (!u) throw badRequest('Choose a partner');
  if (u.status && u.status !== 'active') throw badRequest(`${u.name} is disabled. Enable them first or choose another partner.`);
  return u;
};
const VISIT_ORDER = { assigned: { dueDate: 1, createdAt: 1 }, visited: { visitedAt: -1 }, cancelled: { cancelledAt: -1 } };

async function listMyVisits(req, res) {
  const q = req.valid.query;
  const filter = { partner: req.user._id };
  if (q.status) filter.status = q.status;
  if (q.q) filter.societyName = new RegExp(escapeRegex(q.q), 'i');
  const limit = Math.min(100, q.limit || 20);
  const pageNo = q.page || 1;
  const [items, total, counts] = await Promise.all([
    PartnerVisit.find(filter).sort({ ...(VISIT_ORDER[q.status] || { createdAt: -1 }), _id: -1 }).skip((pageNo - 1) * limit).limit(limit).populate(VISIT_POPULATE).lean(),
    PartnerVisit.countDocuments(filter),
    PartnerVisit.aggregate([{ $match: { partner: req.user._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  res.json({ items: items.map(presentVisit), page: pageNo, limit, total, pages: Math.ceil(total / limit), counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
}

async function getMyVisit(req, res) {
  const v = await PartnerVisit.findOne({ _id: req.valid.params.id, partner: req.user._id }).populate(VISIT_POPULATE).lean();
  if (!v) throw notFound('Visit');
  res.json(presentVisit(v));
}

async function logMyVisit(req, res) {
  const b = req.valid.body;
  const doc = await PartnerVisit.create({ partner: req.user._id, societyName: b.societyName, ...(b.address ? { address: b.address } : {}), ...visitReportFields(b, null) });
  await audit(req, { action: 'platform.visit_logged', targetType: 'PartnerVisit', targetId: doc._id, summary: `${b.societyName}: ${OUTCOME_LABEL[b.outcome]}` });
  res.status(201).json(await loadVisit(doc._id));
}

async function completeMyVisit(req, res) {
  const b = req.valid.body;
  const v = await PartnerVisit.findOne({ _id: req.valid.params.id, partner: req.user._id }).select('status location societyName').lean();
  if (!v) throw notFound('Visit');
  if (v.status !== 'assigned') throw conflict(v.status === 'visited' ? 'This visit is already marked visited.' : 'This visit was cancelled.', 'VISIT_CLOSED');
  // Status guard in the update: a double tap or a second phone can't record it twice.
  const done = await PartnerVisit.findOneAndUpdate({ _id: v._id, partner: req.user._id, status: 'assigned' }, { $set: visitReportFields(b, v.location) }, { returnDocument: 'after' });
  if (!done) throw conflict('This visit was just changed. Pull to refresh.', 'VISIT_CLOSED');
  await audit(req, { action: 'platform.visit_completed', targetType: 'PartnerVisit', targetId: v._id, summary: `${v.societyName}: ${OUTCOME_LABEL[b.outcome]}${done.distanceM !== undefined ? ` (${done.distanceM} m from the planned spot)` : ''}` });
  res.json(await loadVisit(v._id));
}

async function listVisits(req, res) {
  const q = req.valid.query;
  const filter = {};
  if (q.partner) filter.partner = q.partner;
  const base = { ...filter };
  if (q.status) filter.status = q.status;
  if (q.q) filter.societyName = new RegExp(escapeRegex(q.q), 'i');
  const limit = Math.min(100, q.limit || 20);
  const pageNo = q.page || 1;
  const [items, total, counts] = await Promise.all([
    PartnerVisit.find(filter).sort({ ...(VISIT_ORDER[q.status] || { updatedAt: -1 }), _id: -1 }).skip((pageNo - 1) * limit).limit(limit).populate(VISIT_POPULATE).lean(),
    PartnerVisit.countDocuments(filter),
    PartnerVisit.aggregate([{ $match: base.partner ? { partner: new mongoose.Types.ObjectId(String(base.partner)) } : {} }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  res.json({ items: items.map(presentVisit), page: pageNo, limit, total, pages: Math.ceil(total / limit), counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
}

async function visitPartners(_req, res) {
  const items = await User.find({ platformRole: 'sub_admin' }).select('name email status').sort({ name: 1 }).lean();
  res.json({ items: items.map((u) => ({ _id: u._id, name: u.name, email: u.email, active: !u.status || u.status === 'active' })) });
}

async function assignVisit(req, res) {
  const b = req.valid.body;
  const p = await activePartner(b.partnerId);
  const doc = await PartnerVisit.create({
    partner: p._id,
    status: 'assigned',
    assignedBy: req.user._id,
    societyName: b.societyName,
    ...(b.address ? { address: b.address } : {}),
    ...locationFields(b.location),
    ...(b.instructions ? { instructions: b.instructions } : {}),
    ...(b.dueDate ? { dueDate: b.dueDate } : {}),
  });
  await audit(req, { action: 'platform.visit_assigned', targetType: 'PartnerVisit', targetId: doc._id, summary: `${b.societyName} → ${p.name}${b.dueDate ? ` by ${b.dueDate}` : ''}` });
  res.status(201).json(await loadVisit(doc._id));
}

async function updateVisit(req, res) {
  const b = req.valid.body;
  const $set = {};
  const $unset = {};
  let partnerName;
  if (b.partnerId) {
    const p = await activePartner(b.partnerId);
    $set.partner = p._id;
    partnerName = p.name;
  }
  if (b.societyName) $set.societyName = b.societyName;
  for (const k of ['address', 'instructions', 'dueDate']) if (b[k] !== undefined) (b[k] ? ($set[k] = b[k]) : ($unset[k] = 1));
  if (b.location !== undefined) {
    const ops = locationOps(b.location);
    Object.assign($set, ops.$set || {});
    Object.assign($unset, ops.$unset || {});
  }
  const v = await PartnerVisit.findOneAndUpdate({ _id: req.valid.params.id, status: 'assigned' }, { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) }, { returnDocument: 'after' });
  if (!v) {
    if (!(await PartnerVisit.exists({ _id: req.valid.params.id }))) throw notFound('Visit');
    throw conflict('Only visits that are still to be done can be changed.', 'VISIT_CLOSED');
  }
  await audit(req, { action: 'platform.visit_updated', targetType: 'PartnerVisit', targetId: v._id, summary: `${v.societyName}${partnerName ? ` → ${partnerName}` : ''}: ${Object.keys({ ...$set, ...$unset }).join(', ')}` });
  res.json(await loadVisit(v._id));
}

async function cancelVisit(req, res) {
  const b = req.valid.body;
  const v = await PartnerVisit.findOneAndUpdate({ _id: req.valid.params.id, status: 'assigned' }, { $set: { status: 'cancelled', cancelledAt: new Date(), cancelledBy: req.user._id, ...(b.reason ? { cancelReason: b.reason } : {}) } }, { returnDocument: 'after' });
  if (!v) {
    if (!(await PartnerVisit.exists({ _id: req.valid.params.id }))) throw notFound('Visit');
    throw conflict('Only visits that are still to be done can be cancelled.', 'VISIT_CLOSED');
  }
  await audit(req, { action: 'platform.visit_cancelled', targetType: 'PartnerVisit', targetId: v._id, summary: `${v.societyName}${b.reason ? `: ${b.reason}` : ''}` });
  res.json(await loadVisit(v._id));
}

platformRouter.get('/my-visits', requirePartner, validate({ query: myVisitQuery }), listMyVisits);
platformRouter.get('/my-visits/:id', requirePartner, validate({ params: idParam }), getMyVisit);
platformRouter.post('/my-visits', requirePartner, validate({ body: myVisitBody }), logMyVisit);
platformRouter.post('/my-visits/:id/visit', requirePartner, validate({ params: idParam, body: visitDoneBody }), completeMyVisit);
platformRouter.get('/partner-insights', requireOwner, validate({ query: partnerInsightsQuery }), partnerInsights);
platformRouter.get('/visits', requirePlatformPerm('visits.view'), validate({ query: visitListQuery }), listVisits);
platformRouter.get('/visits/partners', requirePlatformPerm('visits.view'), visitPartners);
platformRouter.post('/visits', requirePlatformPerm('visits.manage'), validate({ body: visitAssignBody }), assignVisit);
platformRouter.patch('/visits/:id', requirePlatformPerm('visits.manage'), validate({ params: idParam, body: visitEditBody }), updateVisit);
platformRouter.post('/visits/:id/cancel', requirePlatformPerm('visits.manage'), validate({ params: idParam, body: visitCancelBody }), cancelVisit);

platformRouter.get('/my-earnings', requireSubAdmin, myEarnings);
platformRouter.post('/my-earnings/withdrawals', requireSubAdmin, validate({ body: withdrawalBody }), requestWithdrawal);
platformRouter.get('/subadmin-payouts', requireOwner, page, listSubAdminPayouts);
platformRouter.post('/subadmin-payouts/:id/decision', requireOwner, id, validate({ body: payoutDecisionBody }), decideSubAdminPayout);
platformRouter.get('/subadmins/:id/earnings', requireOwner, id, subAdminEarningsForOwner);
platformRouter.patch('/vendors/:id/subadmin-share', requireOwner, id, validate({ body: subAdminShareBody }), setVendorSubAdminShare);

// ======================= Email codes: sign-in step, forgot password, delivery hand-over (skills/email-otp-auth) =======================
const EMAIL_OTP_TTL_MS = 10 * 60_000;
const EMAIL_OTP_COOLDOWN_MS = 45_000;
const emailOtpHash = (id, code) => hmac(env.otpHashSecret, `email:${id}:${code}`);
const otpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');

const EMAIL_OTP_TEXT = {
  login: (code) => ({ subject: `${code} is your NIVASA sign-in code`, text: `Your NIVASA sign-in code is ${code}.\n\nIt expires in 10 minutes. If you did not try to sign in, change your password in the app.` }),
  reset: (code) => ({ subject: `${code} is your NIVASA password reset code`, text: `Use ${code} to set a new NIVASA password. It expires in 10 minutes.\n\nIf you did not ask for this, ignore this email — your password stays the same.` }),
  delivery: (code, x) => ({
    subject: `${code} is the delivery code for NIVASA order ${x.orderNumber}`,
    text: `Your order ${x.orderNumber} (${x.title}) from ${x.shopName || 'the shop'} is being delivered.\n\nGive this code to the delivery partner only after you receive the order: ${code}\n\nIt expires in 10 minutes.`,
  }),
};

/** Emails a fresh 6-digit code (older open codes for the same purpose/email/ref stop working). Cooldown + 6 per hour. */
async function issueEmailOtp({ purpose, user, email: to, ref, meta: m, ip, extra }) {
  if (!mailConfigured()) throw unavailable('Email is not set up on this server yet, so a code can’t be sent.', 'EMAIL_UNAVAILABLE');
  const key = { purpose, email: to, ...(ref ? { ref } : {}) };
  const latest = await EmailOtp.findOne(key).sort({ createdAt: -1 }).lean();
  // The wait applies only while the last code is still pending (a used or locked code doesn't block a new one;
  // the hourly cap below still limits mail).
  if (latest && !latest.consumedAt && latest.resendAvailableAt && latest.resendAvailableAt > new Date()) {
    const wait = Math.ceil((latest.resendAvailableAt - Date.now()) / 1000);
    throw tooMany(`Please wait ${wait}s before asking for another code.`, wait);
  }
  if ((await EmailOtp.countDocuments({ ...key, createdAt: { $gte: new Date(Date.now() - 3600_000) } })) >= 6) throw tooMany('Too many codes asked for. Try again in an hour.', 3600);
  await EmailOtp.updateMany({ ...key, consumedAt: null }, { consumedAt: new Date() });
  const code = randomCode(6);
  const doc = new EmailOtp({ purpose, user, email: to, ref, meta: m, ip, codeHash: 'pending', expiresAt: new Date(Date.now() + EMAIL_OTP_TTL_MS), resendAvailableAt: new Date(Date.now() + EMAIL_OTP_COOLDOWN_MS) });
  doc.codeHash = emailOtpHash(doc._id, code);
  await doc.save();
  if (!(await sendMail({ to, ...EMAIL_OTP_TEXT[purpose](code, extra || {}) }))) {
    await EmailOtp.deleteOne({ _id: doc._id });
    throw unavailable('The code email could not be sent. Try again in a minute.', 'EMAIL_UNAVAILABLE');
  }
  return { challengeId: doc._id, email: maskEmail(to), expiresInSeconds: EMAIL_OTP_TTL_MS / 1000, resendInSeconds: EMAIL_OTP_COOLDOWN_MS / 1000 };
}

/** Checks a code and consumes the challenge exactly once. `filter` pins purpose (and ref for deliveries). */
async function consumeEmailOtp(challengeId, code, filter) {
  const invalid = () => new AppError(400, 'OTP_INVALID', 'This code is no longer valid. Ask for a new one.');
  const c = isObjectId(challengeId) ? await EmailOtp.findOne({ _id: challengeId, ...filter }).select('+codeHash') : null;
  if (!c || c.consumedAt) throw invalid();
  if (c.expiresAt < new Date()) throw new AppError(400, 'OTP_EXPIRED', 'This code has expired. Ask for a new one.');
  if (c.attempts >= c.maxAttempts) throw new AppError(429, 'OTP_LOCKED', 'Too many wrong codes. Ask for a new one.');
  if (!safeEqual(c.codeHash, emailOtpHash(c._id, code))) {
    const u = await EmailOtp.findOneAndUpdate({ _id: c._id, consumedAt: null }, { $inc: { attempts: 1 } }, { returnDocument: 'after' });
    const left = Math.max(0, c.maxAttempts - (u?.attempts ?? c.maxAttempts));
    if (!left) {
      await EmailOtp.updateOne({ _id: c._id }, { consumedAt: new Date() });
      throw new AppError(429, 'OTP_LOCKED', 'Too many wrong codes. Ask for a new one.');
    }
    throw new AppError(400, 'OTP_INCORRECT', `Wrong code. ${left} attempt${left === 1 ? '' : 's'} left.`);
  }
  const done = await EmailOtp.findOneAndUpdate({ _id: c._id, consumedAt: null }, { consumedAt: new Date() });
  if (!done) throw invalid();
  return c;
}

/** Sign-in second step when the email code is on (env.loginEmailOtp): no session yet, a code goes to the account email. */
async function maybeLoginOtp(req, user, client, deviceName) {
  if (!env.loginEmailOtp) return null;
  if (!user.email) throw forbidden('Your account has no email address, so a sign-in code can’t be sent. Ask your society office or NIVASA to add your email.', 'EMAIL_REQUIRED');
  // Tapping "Login" again right after a code was sent (e.g. back from the code screen): reuse that code, no new mail.
  const pending = await EmailOtp.findOne({ purpose: 'login', email: user.email, consumedAt: null, expiresAt: { $gt: new Date() }, resendAvailableAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean();
  if (pending && pending.meta?.client === client) {
    return { otpRequired: true, challengeId: pending._id, email: maskEmail(user.email), expiresInSeconds: Math.ceil((pending.expiresAt - Date.now()) / 1000), resendInSeconds: Math.ceil((pending.resendAvailableAt - Date.now()) / 1000) };
  }
  const r = await issueEmailOtp({ purpose: 'login', user: user._id, email: user.email, meta: { client, deviceName, accountType: user.accountType || 'member' }, ip: req.ip });
  return { otpRequired: true, ...r };
}

const loginOtpVerifyBody = z.object({ challengeId: objectId, code: otpCode }).strict();
const loginOtpResendBody = z.object({ challengeId: objectId }).strict();

async function verifyLoginOtp(req, res) {
  const c = await consumeEmailOtp(req.valid.body.challengeId, req.valid.body.code, { purpose: 'login' });
  const user = await User.findById(c.user);
  if (!user) throw unauthorized('This account can’t sign in.', 'INVALID_CREDENTIALS');
  if (c.meta?.client === 'gate') return finishGateLogin(req, res, user, c.meta.deviceName);
  if (c.meta?.client === 'partner') return finishPartnerLogin(req, res, user, c.meta.deviceName);
  // Everything checked at the password step is checked again: the account may have changed meanwhile.
  await assertAppAccount(user, { accountType: c.meta?.accountType });
  const tokens = await createSession(user, 'mobile', { ...meta(req), deviceName: c.meta?.deviceName });
  res.json({ ...tokens, isNewUser: false, ...(await profilePayload(user)) });
}

async function resendLoginOtp(req, res) {
  const c = await EmailOtp.findOne({ _id: req.valid.body.challengeId, purpose: 'login' }).lean();
  if (!c || c.createdAt < new Date(Date.now() - 30 * 60_000)) throw new AppError(400, 'OTP_INVALID', 'Sign in again to get a new code.');
  res.json({ otpRequired: true, ...(await issueEmailOtp({ purpose: 'login', user: c.user, email: c.email, meta: c.meta, ip: req.ip })) });
}

// ---------- forgot password (app accounts) ----------
const forgotBody = z.object({ email }).strict();
const newPasswordField = z.string().min(10, 'Password must be at least 10 characters').max(200);
const resetVerifyBody = z.object({ challengeId: objectId, code: otpCode }).strict();
// New app: { resetToken, password } after /auth/password/verify-otp. Older build 14: { challengeId, code, password }.
const resetOtpBody = z.union([
  z.object({ resetToken: z.string().min(20).max(200), password: newPasswordField }).strict(),
  z.object({ challengeId: objectId, code: otpCode, password: newPasswordField }).strict(),
]);
const RESET_TOKEN_TTL_MS = 15 * 60_000;

/** Same answer whether or not the email has an account, so emails can't be discovered here. */
async function forgotPassword(req, res) {
  const mail = req.valid.body.email;
  if (!mailConfigured()) throw unavailable('Email is not set up on this server yet, so a reset code can’t be sent. Ask your society office or NIVASA to set a new password.', 'EMAIL_UNAVAILABLE');
  const user = await User.findOne({ email: mail, platformRole: 'user', status: { $ne: 'disabled' } }).select('_id').lean();
  if (user) return res.json(await issueEmailOtp({ purpose: 'reset', user: user._id, email: mail, ip: req.ip }));
  res.json({ challengeId: new mongoose.Types.ObjectId(), email: maskEmail(mail), expiresInSeconds: EMAIL_OTP_TTL_MS / 1000, resendInSeconds: EMAIL_OTP_COOLDOWN_MS / 1000 });
}

/** Step 2: the code is checked (and used up). Only a right code gets a one-time token for the new-password screen. */
async function verifyResetOtp(req, res) {
  const c = await consumeEmailOtp(req.valid.body.challengeId, req.valid.body.code, { purpose: 'reset' });
  const resetToken = randomToken(32);
  await EmailOtp.updateOne({ _id: c._id }, { $set: { resetTokenHash: sha256(resetToken), resetTokenExpiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) } });
  res.json({ resetToken, expiresInSeconds: RESET_TOKEN_TTL_MS / 1000 });
}

/** Step 3: new password. The token works once and only within 15 minutes of the code being verified. */
async function resetPasswordWithOtp(req, res) {
  const { password } = req.valid.body;
  validatePasswordStrength(password);
  let c;
  if (req.valid.body.resetToken) {
    c = await EmailOtp.findOneAndUpdate(
      { purpose: 'reset', resetTokenHash: sha256(req.valid.body.resetToken), resetTokenUsedAt: null, resetTokenExpiresAt: { $gt: new Date() } },
      { $set: { resetTokenUsedAt: new Date() } },
    );
    if (!c) throw new AppError(400, 'RESET_EXPIRED', 'This reset has expired. Ask for a new code.');
  } else {
    c = await consumeEmailOtp(req.valid.body.challengeId, req.valid.body.code, { purpose: 'reset' });
  }
  const user = await User.findOne({ _id: c.user, platformRole: 'user' }).select('+passwordHash');
  if (!user) throw new AppError(400, 'OTP_INVALID', 'This code is no longer valid. Ask for a new one.');
  user.passwordHash = await hashPassword(password);
  user.passwordChangedAt = new Date();
  user.failedLoginCount = 0;
  user.lockedUntil = undefined;
  if (!user.emailVerifiedAt) user.emailVerifiedAt = new Date();
  if (user.status === 'pending_setup') user.status = 'active';
  await user.save();
  await revokeAllSessions(user._id, 'password_reset_email');
  res.json({ ok: true });
}

router.post('/auth/login/verify', loginLimiter, validate({ body: loginOtpVerifyBody }), verifyLoginOtp);
router.post('/auth/login/resend', loginLimiter, validate({ body: loginOtpResendBody }), resendLoginOtp);
router.post('/auth/password/forgot', loginLimiter, validate({ body: forgotBody }), forgotPassword);
router.post('/auth/password/verify-otp', loginLimiter, validate({ body: resetVerifyBody }), verifyResetOtp);
router.post('/auth/password/reset-otp', loginLimiter, validate({ body: resetOtpBody }), resetPasswordWithOtp);
// Local tests only: read the in-memory mail outbox (never available in production).
if (env.MAIL_TEST_OUTBOX && !env.isProd) {
  router.get('/dev/outbox', (req, res) => {
    const to = String(req.query.to || '').toLowerCase();
    res.json({ items: mailOutbox.filter((m) => !to || m.to === to).slice(-20) });
  });
}

// ======================= Delivery partners (skills/delivery-partners) =======================
const feePaiseField = z.number().int('Fee must be whole paise').min(0, 'Fee can’t be negative').max(1_000_000, 'Keep the fee under ₹10,000');
const partnerCreateBody = z.object({ name: text(120, 2), email, password: z.string().min(10, 'Password must be at least 10 characters').max(200), phone: phone.optional(), feePaise: feePaiseField }).strict();
const partnerUpdateBody = z
  .object({ name: text(120, 2).optional(), phone: phone.nullable().optional(), feePaise: feePaiseField.optional(), status: z.enum(['active', 'disabled']).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Change at least one field');
const partnerPasswordBody = z.object({ password: z.string().min(10, 'Password must be at least 10 characters').max(200) }).strict();
const assignBody = z.object({ partnerId: objectId.nullable() }).strict();
const partnerStatusBody = z.object({ status: z.enum(['shipped', 'out_for_delivery']), note: optText(200) }).strict();
const deliverBody = z.object({ challengeId: objectId, code: otpCode }).strict();
const ASSIGNABLE = ['placed', 'confirmed', 'packed', 'shipped', 'out_for_delivery'];
// Partner steps: packed → shipped ("Picked up") → out for delivery; delivered only with the customer's code.
const PARTNER_STEPS = { packed: ['shipped'], shipped: ['out_for_delivery'], out_for_delivery: [] };

async function partnerWallet(partnerId) {
  const id = oid(partnerId);
  const [d, w] = await Promise.all([
    ProductOrder.aggregate([{ $match: { 'delivery.partner': id, status: 'delivered', 'delivery.deliveredAt': { $exists: true } } }, { $group: { _id: null, n: { $sum: 1 }, fee: { $sum: { $ifNull: ['$delivery.feePaise', 0] } } } }]),
    DeliveryPayout.aggregate([{ $match: { partner: id, status: { $in: ['requested', 'paid'] } } }, { $group: { _id: '$status', sum: { $sum: '$amountPaise' } } }]),
  ]);
  const earnedPaise = d[0]?.fee || 0;
  const paidOutPaise = w.find((x) => x._id === 'paid')?.sum || 0;
  const requestedPaise = w.find((x) => x._id === 'requested')?.sum || 0;
  return { earnedPaise, paidOutPaise, requestedPaise, balancePaise: earnedPaise - paidOutPaise, availablePaise: Math.max(0, earnedPaise - paidOutPaise - requestedPaise), deliveries: d[0]?.n || 0 };
}

const presentPartner = (u, extra = {}) => ({ _id: u._id, name: u.name || null, email: u.email || null, phone: u.phone || null, feePaise: u.delivery?.feePaise ?? 0, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null, ...extra });

async function ownPartner(req, id) {
  const u = await User.findOne({ _id: id, accountType: 'delivery', 'delivery.vendor': req.user._id });
  if (!u) throw notFound('Delivery partner');
  return u;
}

async function listPartners(req, res) {
  const items = await User.find({ accountType: 'delivery', 'delivery.vendor': req.user._id }).sort({ status: 1, name: 1 }).lean();
  const [wallets, active] = await Promise.all([
    Promise.all(items.map((u) => partnerWallet(u._id))),
    ProductOrder.aggregate([{ $match: { vendor: req.user._id, 'delivery.partner': { $in: items.map((u) => u._id) }, status: { $in: ASSIGNABLE } } }, { $group: { _id: '$delivery.partner', n: { $sum: 1 } } }]),
  ]);
  const open = Object.fromEntries(active.map((a) => [String(a._id), a.n]));
  res.json({ items: items.map((u, i) => presentPartner(u, { wallet: wallets[i], activeOrders: open[String(u._id)] || 0 })) });
}

async function createPartner(req, res) {
  const b = req.valid.body;
  validatePasswordStrength(b.password);
  if (await User.exists({ email: b.email })) throw conflict('An account with this email already exists. Use a different email for the delivery partner.', 'EMAIL_EXISTS');
  if (b.phone && (await User.exists({ phone: b.phone }))) throw conflict('An account with this mobile number already exists.', 'ACCOUNT_EXISTS');
  const u = await User.create({ name: b.name, email: b.email, ...(b.phone ? { phone: b.phone } : {}), accountType: 'delivery', passwordHash: await hashPassword(b.password), status: 'active', delivery: { vendor: req.user._id, feePaise: b.feePaise, addedAt: new Date() } });
  await audit(req, { action: 'vendor.delivery_partner_added', targetType: 'User', targetId: u._id, summary: `${b.name} · ${maskEmail(b.email)} · ${formatINR(b.feePaise)} per delivery` });
  res.status(201).json(presentPartner(u.toObject(), { wallet: await partnerWallet(u._id), activeOrders: 0 }));
}

async function updatePartner(req, res) {
  const u = await ownPartner(req, req.valid.params.id);
  const b = req.valid.body;
  if (b.phone && b.phone !== u.phone && (await User.exists({ phone: b.phone, _id: { $ne: u._id } }))) throw conflict('An account with this mobile number already exists.', 'ACCOUNT_EXISTS');
  if (b.name !== undefined) u.name = b.name;
  if (b.phone !== undefined) u.phone = b.phone || undefined;
  if (b.feePaise !== undefined) u.delivery.feePaise = b.feePaise; // future assignments only; assigned orders keep their fee
  const disabling = b.status === 'disabled' && u.status !== 'disabled';
  if (b.status !== undefined) u.status = b.status;
  await u.save();
  if (disabling) await revokeAllSessions(u._id, 'vendor_disabled_partner');
  await audit(req, { action: 'vendor.delivery_partner_updated', targetType: 'User', targetId: u._id, summary: Object.keys(b).join(', ') });
  res.json(presentPartner(u.toObject(), { wallet: await partnerWallet(u._id) }));
}

async function setPartnerPassword(req, res) {
  const u = await ownPartner(req, req.valid.params.id);
  validatePasswordStrength(req.valid.body.password);
  const full = await User.findById(u._id).select('+passwordHash');
  full.passwordHash = await hashPassword(req.valid.body.password);
  full.passwordChangedAt = new Date();
  full.failedLoginCount = 0;
  full.lockedUntil = undefined;
  await full.save();
  await revokeAllSessions(u._id, 'vendor_set_partner_password');
  await audit(req, { action: 'vendor.delivery_partner_password', targetType: 'User', targetId: u._id, summary: u.name });
  res.json({ ok: true });
}

/** Vendor assigns (or with partnerId null, unassigns) a delivery partner. The fee is snapshotted on the order. */
async function assignOrderPartner(req, res) {
  const o = await ProductOrder.findOne({ _id: req.valid.params.id, vendor: req.user._id }).lean();
  if (!o) throw notFound('Order');
  if (o.fulfilment !== 'delivery') throw conflict('This order is collected at the shop — there is nothing to deliver.', 'PICKUP_ORDER');
  if (!ASSIGNABLE.includes(o.status)) throw conflict('Only orders that are not yet delivered or cancelled can be assigned.', 'INVALID_TRANSITION');
  const now = new Date();
  let update;
  let note;
  let partner = null;
  if (req.valid.body.partnerId) {
    partner = await ownPartner(req, req.valid.body.partnerId);
    if (partner.status !== 'active') throw conflict('This delivery partner is disabled. Turn them back on first.', 'PARTNER_DISABLED');
    update = { $set: { delivery: { partner: partner._id, feePaise: partner.delivery?.feePaise ?? 0, assignedAt: now } } };
    note = `Assigned to ${partner.name || 'a delivery partner'}`;
  } else {
    if (!o.delivery?.partner) return res.json(presentOrder(await ProductOrder.findById(o._id).populate(orderPopulate).lean(), 'vendor'));
    update = { $unset: { delivery: 1 } };
    note = 'Delivery partner removed';
  }
  const r = await ProductOrder.findOneAndUpdate({ _id: o._id, vendor: req.user._id, status: { $in: ASSIGNABLE } }, { ...update, $push: { timeline: { status: o.status, note, by: req.user._id, at: now } } }, { returnDocument: 'after' }).populate(orderPopulate).lean();
  if (!r) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
  await audit(req, { action: partner ? 'vendor.order_assigned' : 'vendor.order_unassigned', targetType: 'ProductOrder', targetId: o._id, summary: `${o.orderNumber}: ${note}` });
  if (partner) notifyUsers([partner._id], { type: 'order', title: 'New delivery', body: `${o.orderNumber} · ${o.title}${o.address ? ` → ${o.address.slice(0, 60)}` : ''}`, route: 'Deliveries', id: String(o._id) }).catch(() => {});
  if (o.delivery?.partner && String(o.delivery.partner) !== String(partner?._id || '')) notifyUsers([o.delivery.partner], { type: 'order', title: 'Delivery taken off you', body: `${o.orderNumber} was reassigned by the shop.`, route: 'Deliveries' }).catch(() => {});
  res.json(presentOrder(r, 'vendor'));
}

const presentPayoutFor = (p, opts) => ({ ...presentWithdrawal(p, opts), ...(p.partner?.name !== undefined ? { partner: { _id: p.partner._id, name: p.partner.name || null, email: p.partner.email || null } } : {}) });

async function vendorDeliveryPayouts(req, res) {
  const filter = { vendor: req.user._id, ...(['requested', 'paid', 'rejected'].includes(req.query.status) ? { status: req.query.status } : {}) };
  const page$ = await pagedFind(DeliveryPayout, filter, req.valid.query, { select: '+payTo.accountEnc', populate: [{ path: 'partner', select: 'name email' }] });
  res.json({ ...page$, items: page$.items.map((p) => presentPayoutFor(p, { reveal: p.status === 'requested' })) });
}

async function decideDeliveryPayout(req, res) {
  const { decision, reference, note } = req.valid.body;
  const w = await DeliveryPayout.findOneAndUpdate(
    { _id: req.valid.params.id, vendor: req.user._id, status: 'requested' },
    { $set: { status: decision, reference: decision === 'paid' ? reference : undefined, decisionNote: note, decidedBy: req.user._id, decidedAt: new Date() } },
    { returnDocument: 'after' },
  )
    .populate('partner', 'name email')
    .lean();
  if (!w) throw conflict('This withdrawal was already decided — refresh the list.', 'INVALID_TRANSITION');
  await audit(req, { action: `vendor.delivery_payout_${decision}`, targetType: 'DeliveryPayout', targetId: w._id, summary: `${formatINR(w.amountPaise)} · ${w.partner?.name || ''}${decision === 'paid' ? ` · ref ${reference}` : ` · ${note}`}` });
  notifyUsers([w.partner?._id], { type: 'order', title: decision === 'paid' ? 'Withdrawal paid' : 'Withdrawal rejected', body: decision === 'paid' ? `${formatINR(w.amountPaise)} was paid to you. Reference ${reference}.` : note, route: 'DeliveryWallet' }).catch(() => {});
  res.json(presentPayoutFor(w));
}

vendorRouter.get('/delivery-partners', listPartners);
vendorRouter.post('/delivery-partners', validate({ body: partnerCreateBody }), createPartner);
vendorRouter.patch('/delivery-partners/:id', id$1, validate({ body: partnerUpdateBody }), updatePartner);
vendorRouter.post('/delivery-partners/:id/password', id$1, validate({ body: partnerPasswordBody }), setPartnerPassword);
vendorRouter.post('/orders/:id/assign', id$1, validate({ body: assignBody }), assignOrderPartner);
vendorRouter.get('/delivery-payouts', page, vendorDeliveryPayouts);
vendorRouter.post('/delivery-payouts/:id/decision', id$1, validate({ body: payoutDecisionBody }), decideDeliveryPayout);

// ---------- the delivery partner's own screens ----------
const deliveryRouter = Router();
function requireDeliveryPartner(req, _res, next) {
  if (req.user.accountType !== 'delivery' || !req.user.delivery?.vendor) throw forbidden('This is for delivery partner accounts only.', 'DELIVERY_ONLY');
  next();
}
deliveryRouter.use(authenticate, requireDeliveryPartner);

/** What a partner sees: the customer's name, phone, address and what to collect — never the vendor's money. */
function presentDeliveryOrder(o) {
  const cod = o.paymentMethod === 'cod' && o.payment?.status === 'unpaid';
  return {
    _id: o._id,
    orderNumber: o.orderNumber,
    title: o.title,
    unit: o.unit || null,
    quantity: o.quantity,
    photoUrl: mediaUrl(o.photo?.mimeType ? o.photo : null),
    status: o.status,
    statusText: ORDER_STATUS_TEXT[o.status] || o.status,
    customer: { name: o.customerName || null, phone: o.customerPhone || null },
    address: o.address || null,
    note: o.note || null,
    shopName: o.shopName || null,
    pickupAddress: o.pickupAddress || null,
    paymentMethod: o.paymentMethod,
    collectPaise: cod ? o.payablePaise : 0,
    feePaise: o.delivery?.feePaise ?? 0,
    assignedAt: o.delivery?.assignedAt || null,
    deliveredAt: o.delivery?.deliveredAt || null,
    nextStatuses: PARTNER_STEPS[o.status] || [],
    canDeliver: ['shipped', 'out_for_delivery'].includes(o.status),
    timeline: (o.timeline || []).map((t) => ({ status: t.status, note: t.note || null, at: t.at })),
    createdAt: o.createdAt,
  };
}

async function myDeliveryOrder(req) {
  const o = await ProductOrder.findOne({ _id: req.valid.params.id, 'delivery.partner': req.user._id }).populate('photo').lean();
  if (!o) throw notFound('Delivery');
  return o;
}

async function deliveryMe(req, res) {
  const shop = await VendorProfile.findOne({ user: req.user.delivery.vendor }).select('shopName businessName').lean();
  res.json({ user: { _id: req.user._id, name: req.user.name, email: req.user.email, phone: req.user.phone || null }, shop: { _id: req.user.delivery.vendor, name: shop?.shopName || shop?.businessName || null }, feePaise: req.user.delivery.feePaise ?? 0, wallet: await partnerWallet(req.user._id) });
}

async function deliveryOrders(req, res) {
  const done = req.query.tab === 'done';
  const filter = { 'delivery.partner': req.user._id, status: done ? { $in: ['delivered', 'cancelled'] } : { $in: ASSIGNABLE } };
  const page$ = await pagedFind(ProductOrder, filter, { ...req.valid.query, sort: done ? '-updatedAt' : 'createdAt' }, { sortable: ['createdAt', 'updatedAt'], populate: [{ path: 'photo' }] });
  const counts = await ProductOrder.aggregate([{ $match: { 'delivery.partner': req.user._id, status: { $in: ASSIGNABLE } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  res.json({ ...page$, items: page$.items.map(presentDeliveryOrder), active: counts.reduce((a, c) => a + c.n, 0) });
}

async function deliveryOrder(req, res) {
  res.json(presentDeliveryOrder(await myDeliveryOrder(req)));
}

async function deliveryStep(req, res) {
  const o = await myDeliveryOrder(req);
  const to = req.valid.body.status;
  if (!(PARTNER_STEPS[o.status] || []).includes(to)) throw conflict(o.status === 'placed' || o.status === 'confirmed' ? 'The shop hasn’t packed this order yet.' : `An order that is "${ORDER_STATUS_TEXT[o.status] || o.status}" can't move to "${ORDER_STATUS_TEXT[to]}".`, 'INVALID_TRANSITION');
  const now = new Date();
  const r = await ProductOrder.findOneAndUpdate({ _id: o._id, 'delivery.partner': req.user._id, status: o.status }, { $set: { status: to }, $push: { timeline: { status: to, note: req.valid.body.note || (to === 'shipped' ? 'Picked up by the delivery partner' : undefined), by: req.user._id, at: now } } }, { returnDocument: 'after' }).populate('photo').lean();
  if (!r) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
  notifyUsers([o.customer], { type: 'order', title: ORDER_STATUS_TEXT[to], body: `${o.orderNumber} · ${o.title}`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
  res.json(presentDeliveryOrder(r));
}

/** Emails the customer the hand-over code (resend = call again after the cooldown). */
async function deliveryOtp(req, res) {
  const o = await myDeliveryOrder(req);
  if (!['shipped', 'out_for_delivery'].includes(o.status)) throw conflict('Pick the order up first, then ask for the customer’s code at the door.', 'INVALID_TRANSITION');
  const customer = await User.findById(o.customer).select('email').lean();
  if (!customer?.email) throw conflict('This customer has no email address, so a code can’t be sent. Ask the shop to unassign you and mark it delivered.', 'CUSTOMER_NO_EMAIL');
  const r = await issueEmailOtp({ purpose: 'delivery', user: o.customer, email: customer.email, ref: o._id, ip: req.ip, extra: { orderNumber: o.orderNumber, title: o.title, shopName: o.shopName } });
  notifyUsers([o.customer], { type: 'order', title: 'Your delivery code was emailed', body: `${o.orderNumber}: give the code to the delivery partner only after you receive the order.`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
  res.json(r);
}

/** The customer's code completes the delivery: order delivered, COD settled once, the fee lands in the wallet. */
async function deliveryComplete(req, res) {
  const o = await myDeliveryOrder(req);
  if (!['shipped', 'out_for_delivery'].includes(o.status)) throw conflict(o.status === 'delivered' ? 'This order is already delivered.' : 'Pick the order up first.', 'INVALID_TRANSITION');
  await consumeEmailOtp(req.valid.body.challengeId, req.valid.body.code, { purpose: 'delivery', ref: o._id });
  const now = new Date();
  const $set = { status: 'delivered', 'delivery.deliveredAt': now };
  if (o.paymentMethod === 'cod' && o.payment?.status === 'unpaid') $set.payment = await withSubAdminShare(o.vendor, { status: 'paid', method: 'cash', paidAt: now, ...orderSettlement(o, o.payablePaise) });
  const r = await ProductOrder.findOneAndUpdate(
    { _id: o._id, 'delivery.partner': req.user._id, status: { $in: ['shipped', 'out_for_delivery'] } },
    { $set, $push: { timeline: { status: 'delivered', note: `Delivered by ${req.user.name || 'the delivery partner'} (customer code verified)`, by: req.user._id, at: now } } },
    { returnDocument: 'after' },
  )
    .populate('photo')
    .lean();
  if (!r) throw conflict('This order changed — refresh and try again.', 'INVALID_TRANSITION');
  await audit(req, { action: 'delivery.order_delivered', targetType: 'ProductOrder', targetId: o._id, summary: `${o.orderNumber} · fee ${formatINR(o.delivery?.feePaise || 0)}${$set.payment ? ` · COD ${formatINR(o.payablePaise)}` : ''}` });
  notifyUsers([o.customer], { type: 'order', title: 'Delivered', body: `${o.orderNumber} · ${o.title}`, route: 'MyOrders', id: String(o._id) }).catch(() => {});
  notifyUsers([o.vendor], { type: 'order', title: 'Order delivered', body: `${o.orderNumber} delivered by ${req.user.name || 'your delivery partner'}${$set.payment ? ` · collect ${formatINR(o.payablePaise)} cash from them` : ''}`, route: 'VendorOrders', id: String(o._id) }).catch(() => {});
  res.json(presentDeliveryOrder(r));
}

async function deliveryWallet(req, res) {
  const id = req.user._id;
  const [wallet, recent, withdrawals] = await Promise.all([
    partnerWallet(id),
    ProductOrder.find({ 'delivery.partner': id, status: 'delivered', 'delivery.deliveredAt': { $exists: true } }).select('orderNumber title delivery').sort({ 'delivery.deliveredAt': -1 }).limit(50).lean(),
    DeliveryPayout.find({ partner: id }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  res.json({ wallet, items: recent.map((o) => ({ _id: o._id, orderNumber: o.orderNumber, title: o.title, deliveredAt: o.delivery?.deliveredAt, feePaise: o.delivery?.feePaise ?? 0 })), withdrawals: withdrawals.map((w) => presentWithdrawal(w)) });
}

async function deliveryWithdraw(req, res) {
  const b = req.valid.body;
  if (b.method === 'bank' && !env.kycKey) throw unavailable('Bank withdrawals are not set up on this server yet. Use UPI.', 'KYC_UNAVAILABLE');
  const wallet = await partnerWallet(req.user._id);
  if (wallet.requestedPaise > 0) throw conflict('You already have a withdrawal waiting for the shop. Wait until it is paid or rejected.', 'WITHDRAWAL_OPEN');
  if (b.amountPaise > wallet.availablePaise) throw badRequest(`You can withdraw up to ${formatINR(wallet.availablePaise)}.`);
  const payTo = b.method === 'upi' ? { method: 'upi', upiId: b.upiId } : { method: 'bank', accountHolder: b.accountHolder, accountEnc: encryptKyc(b.accountNumber), accountLast4: b.accountNumber.slice(-4), ifsc: b.ifsc };
  let w;
  try {
    w = await DeliveryPayout.create({ partner: req.user._id, vendor: req.user.delivery.vendor, amountPaise: b.amountPaise, payTo, note: b.note });
  } catch (err) {
    if (err?.code === 11000) throw conflict('You already have a withdrawal waiting for the shop.', 'WITHDRAWAL_OPEN');
    throw err;
  }
  await audit(req, { action: 'delivery.withdrawal_requested', targetType: 'DeliveryPayout', targetId: w._id, summary: `${formatINR(b.amountPaise)} to ${b.method === 'upi' ? b.upiId : `a/c ••${payTo.accountLast4}`}` });
  notifyUsers([req.user.delivery.vendor], { type: 'order', title: 'Delivery partner withdrawal', body: `${req.user.name || 'A delivery partner'} asked for ${formatINR(b.amountPaise)}.`, route: 'DeliveryPartners' }).catch(() => {});
  res.status(201).json(presentWithdrawal(w.toObject()));
}

deliveryRouter.get('/me', deliveryMe);
deliveryRouter.get('/orders', page, deliveryOrders);
deliveryRouter.get('/orders/:id', id$1, deliveryOrder);
deliveryRouter.post('/orders/:id/status', id$1, validate({ body: partnerStatusBody }), deliveryStep);
deliveryRouter.post('/orders/:id/otp', id$1, deliveryOtp);
deliveryRouter.post('/orders/:id/deliver', id$1, validate({ body: deliverBody }), deliveryComplete);
deliveryRouter.get('/wallet', deliveryWallet);
deliveryRouter.post('/wallet/withdrawals', validate({ body: withdrawalBody }), deliveryWithdraw);

// ======================= App banners (skills/app-banners) =======================
const BANNER_LIMIT = 10;
const bannerCreateBody = z.object({ audience: z.enum(['member', 'vendor']), imageId: objectId, title: optText(120), active: z.boolean().default(true) }).strict();
const bannerUpdateBody = z
  .object({ title: z.string().trim().max(120).nullable().optional(), active: z.boolean().optional(), sort: z.number().int().min(0).max(1000).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Change at least one field');
// Banner size on the app screen, per audience (Master Admin → Banners → Display). Shape = width : height.
const BANNER_SHAPES = { wide: { label: 'Wide 3:1', ratio: 3 }, standard: { label: 'Standard 5:2', ratio: 2.5 }, tall: { label: 'Tall 2:1', ratio: 2 }, photo: { label: 'Photo 16:9', ratio: 16 / 9 } };
const BANNER_DISPLAY_DEFAULT = { shape: 'standard', fullWidth: false };
// Custom = any width : height between 1:1 (square) and 5:1 (very wide strip), whole numbers 1–100.
const bannerDisplayBody = z
  .object({ shape: z.enum([...Object.keys(BANNER_SHAPES), 'custom']), fullWidth: z.boolean(), width: z.number().int().min(1).max(100).optional(), height: z.number().int().min(1).max(100).optional() })
  .strict()
  .superRefine((v, ctx) => {
    if (v.shape !== 'custom') return;
    if (!v.width || !v.height) return ctx.addIssue({ code: 'custom', path: ['width'], message: 'Enter the width and height (e.g. 4 and 1)' });
    const r = v.width / v.height;
    if (r < 1 || r > 5) ctx.addIssue({ code: 'custom', path: ['width'], message: 'Choose between 1:1 (square) and 5:1 (very wide)' });
  })
  .transform((v) => (v.shape === 'custom' ? v : { shape: v.shape, fullWidth: v.fullWidth }));
const shapeLabel = (v) => (v.shape === 'custom' ? `Custom ${v.width}:${v.height}` : BANNER_SHAPES[v.shape].label);
async function bannerDisplay(audience) {
  const v = await platformSetting(`banners.display.${audience}`, null);
  const fullWidth = typeof v?.fullWidth === 'boolean' ? v.fullWidth : BANNER_DISPLAY_DEFAULT.fullWidth;
  if (v?.shape === 'custom' && v.width > 0 && v.height > 0) return { shape: 'custom', width: v.width, height: v.height, aspectRatio: v.width / v.height, fullWidth };
  const shape = BANNER_SHAPES[v?.shape] ? v.shape : BANNER_DISPLAY_DEFAULT.shape;
  return { shape, aspectRatio: BANNER_SHAPES[shape].ratio, fullWidth };
}
async function setBannerDisplay(req, res) {
  const audience = req.params.audience;
  if (!['member', 'vendor'].includes(audience)) throw notFound('Banner screen');
  const value = req.valid.body;
  await PlatformSetting.findOneAndUpdate({ key: `banners.display.${audience}` }, { value, updatedBy: req.user._id }, { upsert: true });
  await audit(req, { action: 'platform.banner_display', targetType: 'PlatformSetting', targetId: `banners.display.${audience}`, summary: `${audience} banners: ${shapeLabel(value)}${value.fullWidth ? ', full width' : ''}`, changes: value });
  res.json(await bannerDisplay(audience));
}

const isVideoMedia = (m) => /^video\//.test(m?.mimeType || '');
const presentBanner = (b) => ({ _id: b._id, audience: b.audience, title: b.title || null, active: b.active, sort: b.sort, mediaType: isVideoMedia(b.image) ? 'video' : 'image', imageUrl: isVideoMedia(b.image) ? null : mediaUrl(b.image), videoUrl: isVideoMedia(b.image) ? mediaUrl(b.image) : null, createdAt: b.createdAt });

async function listBannersPlatform(_req, res) {
  const items = await Banner.find({}).populate('image').sort({ sort: 1, createdAt: 1 }).lean();
  const [member, vendor] = await Promise.all([bannerDisplay('member'), bannerDisplay('vendor')]);
  res.json({ member: items.filter((b) => b.audience === 'member').map(presentBanner), vendor: items.filter((b) => b.audience === 'vendor').map(presentBanner), limit: BANNER_LIMIT, display: { member, vendor }, shapes: [...Object.entries(BANNER_SHAPES).map(([key, v]) => ({ key, label: v.label, aspectRatio: v.ratio })), { key: 'custom', label: 'Custom', aspectRatio: null, custom: true, min: 1, max: 5 }] });
}

async function uploadBannerImage(req, res) {
  if (!req.file) throw badRequest('Choose an image or a video to upload');
  const sig = SIGNATURES.find((x) => x.test(req.file.buffer));
  if (sig?.video && req.file.size > BANNER_VIDEO_MAX_MB * 1024 * 1024) throw badRequest(`Banner videos must be ${BANNER_VIDEO_MAX_MB} MB or smaller`);
  if (!sig?.video && req.file.size > BANNER_IMAGE_MAX_MB * 1024 * 1024) throw badRequest(`Banner images must be ${BANNER_IMAGE_MAX_MB} MB or smaller`);
  const media = await storeUpload(req.file, { owner: req.user._id, society: null, purpose: 'banner' });
  res.status(201).json({ _id: media._id, url: mediaUrl(media), mimeType: media.mimeType, size: media.size });
}

async function createBanner(req, res) {
  const b = req.valid.body;
  if (!(await UploadedMedia.exists({ _id: b.imageId, purpose: 'banner' }))) throw badRequest('Upload the banner image again');
  if ((await Banner.countDocuments({ audience: b.audience })) >= BANNER_LIMIT) throw conflict(`At most ${BANNER_LIMIT} banners per screen. Delete one first.`, 'BANNER_LIMIT');
  const last = await Banner.findOne({ audience: b.audience }).sort({ sort: -1 }).select('sort').lean();
  const doc = await Banner.create({ audience: b.audience, image: b.imageId, title: b.title, active: b.active, sort: (last?.sort ?? -1) + 1, createdBy: req.user._id });
  await audit(req, { action: 'platform.banner_created', targetType: 'Banner', targetId: doc._id, summary: `${b.audience} banner${b.title ? `: ${b.title}` : ''}` });
  res.status(201).json(presentBanner(await Banner.findById(doc._id).populate('image').lean()));
}

async function updateBanner(req, res) {
  const b = req.valid.body;
  const $set = {};
  if (b.title !== undefined) $set.title = b.title || undefined;
  if (b.active !== undefined) $set.active = b.active;
  if (b.sort !== undefined) $set.sort = b.sort;
  const doc = await Banner.findOneAndUpdate({ _id: req.valid.params.id }, { $set }, { returnDocument: 'after' }).populate('image').lean();
  if (!doc) throw notFound('Banner');
  await audit(req, { action: 'platform.banner_updated', targetType: 'Banner', targetId: doc._id, summary: Object.keys(b).join(', ') });
  res.json(presentBanner(doc));
}

async function deleteBanner(req, res) {
  const doc = await Banner.findOneAndDelete({ _id: req.valid.params.id }).lean();
  if (!doc) throw notFound('Banner');
  await audit(req, { action: 'platform.banner_deleted', targetType: 'Banner', targetId: doc._id, summary: `${doc.audience} banner` });
  res.json({ ok: true });
}

/** App: active banners for the caller's own screen (members → member home, vendors → vendor dashboard). */
async function appBanners(req, res) {
  const audience = req.user.accountType === 'vendor' ? 'vendor' : req.user.accountType === 'delivery' ? null : 'member';
  if (!audience) return res.json({ items: [], display: { ...BANNER_DISPLAY_DEFAULT, aspectRatio: BANNER_SHAPES.standard.ratio } });
  const [items, display] = await Promise.all([Banner.find({ audience, active: true }).populate('image').sort({ sort: 1, createdAt: 1 }).limit(BANNER_LIMIT).lean(), bannerDisplay(audience)]);
  // Older app builds only draw images: they get video banners only when they ask with ?media=video.
  const videos = String(req.query.media || '').split(',').includes('video');
  res.json({ items: items.filter((b) => b.image && (videos || !isVideoMedia(b.image))).map((b) => ({ _id: b._id, title: b.title || null, mediaType: isVideoMedia(b.image) ? 'video' : 'image', imageUrl: isVideoMedia(b.image) ? null : mediaUrl(b.image), videoUrl: isVideoMedia(b.image) ? mediaUrl(b.image) : null })), display });
}

platformRouter.get('/banners', requirePlatformPerm('banners.view'), listBannersPlatform);
platformRouter.post('/banners/uploads', requirePlatformPerm('banners.manage'), drainUnreadBody, uploadLimiter, bannerUploadMiddleware, uploadBannerImage);
platformRouter.post('/banners', requirePlatformPerm('banners.manage'), validate({ body: bannerCreateBody }), createBanner);
platformRouter.put('/banners/display/:audience', requirePlatformPerm('banners.manage'), validate({ body: bannerDisplayBody }), setBannerDisplay);
platformRouter.patch('/banners/:id', requirePlatformPerm('banners.manage'), id, validate({ body: bannerUpdateBody }), updateBanner);
platformRouter.delete('/banners/:id', requirePlatformPerm('banners.manage'), id, deleteBanner);
router.get('/banners', authenticate, appBanners);

// ======================= Member wallet + ₹50 joining bonus (skills/member-wallet) =======================
const NO_WALLET = Object.freeze({ usedPaise: 0, lapsedPaise: 0 });

/** +₹50 once per account, when a society with the bonus on approves the member. Safe to call twice. */
async function creditJoiningBonus(userId, societyId) {
  const society = await Society.findById(societyId).select('name settings').lean();
  if (!society || society.settings?.joiningBonus === false) return null;
  const now = new Date();
  const u = await User.findOneAndUpdate(
    { _id: userId, accountType: { $nin: ['vendor', 'delivery'] }, 'joiningBonus.creditedAt': null },
    { $set: { joiningBonus: { creditedAt: now, society: societyId, amountPaise: JOINING_BONUS_PAISE } }, $inc: { walletPaise: JOINING_BONUS_PAISE } },
    { returnDocument: 'after' },
  ).lean();
  if (!u) return null;
  await WalletEntry.create({ user: u._id, direction: 'credit', reason: 'joining_bonus', amountPaise: JOINING_BONUS_PAISE, balanceAfterPaise: u.walletPaise, society: societyId, note: `Joining bonus · ${society.name}` });
  notifyUsers([u._id], { society: societyId, type: 'wallet', title: 'You got ₹50 in your wallet 🎉', body: 'Joining bonus from NIVASA. Use it on any product or service in the Marketplace.', route: 'Wallet' }).catch(() => {});
  return u;
}

/**
 * Uses the member's wallet on a purchase: up to maxPaise is applied and the WHOLE wallet becomes ₹0 at once (the rest
 * lapses). Atomic: two purchases at the same moment can't both use it.
 */
async function takeWallet(user, maxPaise) {
  if (user.accountType && user.accountType !== 'member') throw forbidden('Only member accounts have a wallet.', 'MEMBER_ONLY');
  if (!(maxPaise > 0)) throw badRequest('There is nothing to pay with the wallet.');
  const before = await User.findOneAndUpdate({ _id: user._id, walletPaise: { $gt: 0 } }, { $set: { walletPaise: 0 } }, { returnDocument: 'before' }).select('walletPaise').lean();
  if (!before) throw conflict('Your wallet is empty.', 'WALLET_EMPTY');
  const usedPaise = Math.min(before.walletPaise, maxPaise);
  return { usedPaise, lapsedPaise: before.walletPaise - usedPaise };
}

/** The purchase didn't happen: put back exactly what was taken (no history entries were written yet). */
async function giveWalletBack(userId, w) {
  const total = (w?.usedPaise || 0) + (w?.lapsedPaise || 0);
  if (total > 0) await User.updateOne({ _id: userId }, { $inc: { walletPaise: total } });
}

async function recordWalletUse(userId, refKind, ref, w, label) {
  if (!(w.usedPaise > 0)) return;
  await WalletEntry.create({ user: userId, direction: 'debit', reason: 'used', amountPaise: w.usedPaise, balanceAfterPaise: w.lapsedPaise, refKind, ref, note: label?.slice(0, 200) });
  if (w.lapsedPaise > 0) await WalletEntry.create({ user: userId, direction: 'debit', reason: 'lapsed', amountPaise: w.lapsedPaise, balanceAfterPaise: 0, refKind, ref, note: 'Rest of the wallet ends when it is used' });
}

/** Order / booking cancelled or declined: everything the wallet gave comes back, exactly once. */
async function refundWallet(refKind, refId) {
  const Model = refKind === 'order' ? ProductOrder : ServiceBooking;
  const d = await Model.findOneAndUpdate({ _id: refId, walletPaise: { $gt: 0 }, walletRefundedAt: null }, { $set: { walletRefundedAt: new Date() } }, { returnDocument: 'after' }).select('customer walletPaise walletLapsedPaise orderNumber offerTitle').lean();
  if (!d) return false;
  const amountPaise = d.walletPaise + (d.walletLapsedPaise || 0);
  const u = await User.findOneAndUpdate({ _id: d.customer }, { $inc: { walletPaise: amountPaise } }, { returnDocument: 'after' }).select('walletPaise').lean();
  await WalletEntry.create({ user: d.customer, direction: 'credit', reason: 'refund', amountPaise, balanceAfterPaise: u?.walletPaise ?? amountPaise, refKind, ref: refId, note: refKind === 'order' ? `Order ${d.orderNumber} cancelled` : `Booking "${d.offerTitle}" cancelled` });
  notifyUsers([d.customer], { type: 'wallet', title: `${formatINR(amountPaise)} back in your wallet`, body: refKind === 'order' ? `Order ${d.orderNumber} was cancelled.` : `Your booking "${d.offerTitle}" was cancelled.`, route: 'Wallet' }).catch(() => {});
  return true;
}

const WALLET_REASON_TEXT = { joining_bonus: 'Joining bonus', used: 'Used on a purchase', lapsed: 'Rest of wallet ended', refund: 'Refund' };
function requireMemberAccount(req, _res, next) {
  if (req.user.accountType && req.user.accountType !== 'member') return next(forbidden('Only member accounts have a wallet.', 'MEMBER_ONLY'));
  next();
}

async function myWallet(req, res) {
  const [u, entries] = await Promise.all([
    User.findById(req.user._id).select('walletPaise joiningBonus').populate('joiningBonus.society', 'name').lean(),
    WalletEntry.find({ user: req.user._id }).sort({ createdAt: -1, _id: -1 }).limit(50).lean(),
  ]);
  res.json({
    balancePaise: u?.walletPaise || 0,
    joiningBonus: u?.joiningBonus?.creditedAt ? { amountPaise: u.joiningBonus.amountPaise || JOINING_BONUS_PAISE, creditedAt: u.joiningBonus.creditedAt, society: u.joiningBonus.society ? { _id: u.joiningBonus.society._id, name: u.joiningBonus.society.name } : null } : null,
    rules: { usableOn: ['products', 'services'], wholeWalletAtOnce: true },
    items: entries.map((e) => ({ _id: e._id, direction: e.direction, reason: e.reason, title: WALLET_REASON_TEXT[e.reason], note: e.note || null, amountPaise: e.amountPaise, balanceAfterPaise: e.balanceAfterPaise, ref: e.ref ? { kind: e.refKind, _id: e.ref } : null, createdAt: e.createdAt })),
  });
}

async function walletBonusSeen(req, res) {
  await User.updateOne({ _id: req.user._id, 'joiningBonus.creditedAt': { $ne: null }, 'joiningBonus.seenAt': null }, { $set: { 'joiningBonus.seenAt': new Date() } });
  res.json({ ok: true });
}

const joiningBonusBody = z.object({ enabled: z.boolean() }).strict();
async function setSocietyJoiningBonus(req, res) {
  const s = await Society.findByIdAndUpdate(req.valid.params.id, { 'settings.joiningBonus': req.valid.body.enabled }, { returnDocument: 'after' }).select('name settings').lean();
  if (!s) throw notFound('Society');
  await audit(req, { action: 'society.joining_bonus', society: s._id, targetType: 'Society', targetId: s._id, summary: `₹50 joining bonus for new members ${req.valid.body.enabled ? 'on' : 'off'}` });
  res.json({ joiningBonus: s.settings?.joiningBonus !== false });
}

router.get('/wallet', authenticate, requireMemberAccount, myWallet);
router.post('/wallet/bonus-seen', authenticate, requireMemberAccount, walletBonusSeen);
platformRouter.patch('/societies/:id/joining-bonus', requirePlatformPerm('societies.manage'), id, validate({ body: joiningBonusBody }), setSocietyJoiningBonus);

platformRouter.get('/vendors', requirePlatformPerm('vendors.view'), page, listVendors);
platformRouter.post('/vendors', requirePlatformPerm('vendors.manage'), validate({ body: adminVendorCreate }), createVendorByAdmin);
platformRouter.post('/vendors/uploads', requirePlatformPerm('vendors.manage'), drainUnreadBody, uploadLimiter, uploadMiddleware, adminVendorUpload);
platformRouter.put('/vendors/:id/kyc-details', requirePlatformPerm('vendors.manage'), id, validate({ body: adminKycBody }), setVendorKycByAdmin);
platformRouter.get('/vendors/:id', requirePlatformPerm('vendors.view'), id, getVendor);
platformRouter.post('/vendors/:id/kyc', requirePlatformPerm('vendors.manage'), id, validate({ body: kycDecision }), decideVendorKyc);
platformRouter.post('/vendors/:id/reveal', requirePlatformPerm('vendors.manage'), id, reason, revealVendorKyc);
platformRouter.patch('/vendors/:id/pricing', requireOwner, id, validate({ body: vendorPricingBody }), setVendorPricing);
platformRouter.get('/ads', requirePlatformPerm('ads.view'), page, listAdsPlatform);
platformRouter.get('/ads/:id', requirePlatformPerm('ads.view'), id, getAdPlatform);
platformRouter.post('/ads/:id/review', requirePlatformPerm('ads.manage'), id, validate({ body: adDecision }), decideAd);
platformRouter.get('/service-bookings', requirePlatformPerm('service_bookings.view'), page, listServiceBookingsPlatform);
platformRouter.get('/earnings', requirePlatformPerm('earnings.view'), page, platformEarnings);
platformRouter.get('/product-orders', requirePlatformPerm('orders.view'), page, listProductOrdersPlatform);
platformRouter.post('/product-orders/:id/refund-retry', requirePlatformPerm('vendors.manage'), id, platformRetryOrderRefund);
platformRouter.post('/vendors/:id/payout', requireOwner, id, platformVendorPayout);
platformRouter.patch('/vendors/:id/payout-details', requireOwner, id, validate({ body: payoutDetailsBody }), setVendorPayoutDetails);

// Sub-admins: owner only, never grantable.
platformRouter.get('/subadmins', requireOwner, listSubAdmins);
platformRouter.post('/subadmins', requireOwner, validate({ body: subAdminCreate }), createSubAdmin);
platformRouter.patch('/subadmins/:id', requireOwner, id, validate({ body: subAdminUpdate }), updateSubAdmin);
platformRouter.post('/subadmins/:id/status', requireOwner, id, validate({ body: subAdminStatus }), setSubAdminStatus);
platformRouter.post('/subadmins/:id/password', requireOwner, id, validate({ body: subAdminPassword }), setSubAdminPassword);
platformRouter.get('/subadmins/:id/activity', requireOwner, id, page, subAdminActivity);

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY);

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/health' },
      serializers: {
        req: (req) => ({ method: req.method, url: req.url.replace(/([?&](sig|token)=)[^&]+/g, '$1[REDACTED]') }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      // Any website may call the API. Auth is a bearer token the page must hold (no cookies, credentials: false),
      // so another origin gains nothing it couldn't do with curl.
      origin: true,
      credentials: false,
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Society-Id', 'X-Action-Reason'],
      exposedHeaders: ['Content-Disposition'],
      maxAge: 600,
    }),
  );
  app.use(compression());

  // Liveness and readiness.
  app.get('/health', (_req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()) }));
  app.get('/ready', (_req, res) => {
    const ready = isDatabaseReady();
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', database: ready ? 'connected' : 'disconnected' });
  });

  // Payment webhooks must see the exact raw bytes for signature verification — mounted before express.json().
  app.post('/api/v1/payments/webhook/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const outcome = await handleWebhook(req.body, req.get('x-razorpay-signature'), req.get('x-razorpay-event-id'));
    res.json({ ok: true, outcome });
  });

  app.post('/api/v1/payments/webhook/cashfree', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const outcome = await handleCashfreeWebhook(req.body, req.get('x-webhook-signature'), req.get('x-webhook-timestamp'));
    res.json({ ok: true, outcome });
  });
  // Hosted checkout + return pages (HTML) for the app's in-app browser.
  app.get('/api/v1/pay/checkout/:orderId', checkoutPage);
  app.get('/api/v1/pay/return', checkoutReturnPage);

  app.use(express.json({ limit: '200kb' }));
  app.use(globalLimiter);

  app.get('/media/:id', serveMedia);

  app.use('/api/v1', router);
  app.use('/api/v1/resident', residentRouter);
  app.use('/api/v1/society', societyRouter);
  app.use('/api/v1/platform', platformRouter);
  app.use('/api/v1/vendor', vendorRouter);
  app.use('/api/v1/gate', gateRouter);
  app.use('/api/v1/delivery', deliveryRouter);
  app.use('/api/v1', listingsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

const TICK_MS = 5 * 60_000;
let timer = null;

/**
 * Claim a job run exactly once across restarts and multiple backend instances.
 * Returns false if another run already claimed the key.
 */
async function claim(key) {
  try {
    await JobLock.create({ key });
    return true;
  } catch (err) {
    if (err.code === 11000) return false;
    throw err;
  }
}

async function finish(key, status, detail) {
  if (status === 'failed') {
    // Release the lock so the next tick retries; the underlying operations are idempotent.
    await JobLock.deleteOne({ key });
    logger.error({ key, detail }, 'Scheduled job failed; will retry');
    return;
  }
  await JobLock.updateOne({ key }, { status, detail, finishedAt: new Date() });
}

async function runAutoBilling(now = new Date()) {
  const period = currentPeriod(now);
  const day = Number(istDay(now).slice(8, 10));
  const societies = await Society.find({ status: 'active', 'billing.autoGenerate': true, 'billing.generateOnDay': { $lte: day } }).select('_id').lean();
  for (const s of societies) {
    const key = `billing:${s._id}:${period}`;
    if (!(await claim(key))) continue;
    try {
      const r = await generateInvoices(s._id, period, {});
      await finish(key, 'done', `${r.created} created`);
    } catch (err) {
      await finish(key, 'failed', err.message);
    }
  }
}

/** Due-soon (3 days before), due-day and overdue (+3, +10 days) reminders; each sent once per invoice. */
async function runReminders(now = new Date()) {
  const open = await MaintenanceInvoice.find({ active: true, status: { $in: ['unpaid', 'partially_paid'] }, dueDate: { $gt: new Date(now.getTime() - 11 * 86400_000), $lt: new Date(now.getTime() + 3 * 86400_000) } }).lean();
  for (const inv of open) {
    const days = Math.ceil((inv.dueDate - now) / 86400_000);
    const stage = days >= 2 && days <= 3 ? 'due_soon' : days >= 0 && days <= 1 ? 'due_today' : days <= -2 && days >= -4 ? 'overdue_3' : days <= -10 ? 'overdue_10' : null;
    if (!stage) continue;
    if (!(await claim(`reminder:${inv._id}:${stage}`))) continue;
    const balance = inv.totalPaise - inv.paidPaise;
    await notifyFlatResidents(inv.society, inv.flat, {
      type: 'reminder',
      title: stage.startsWith('overdue') ? 'Maintenance payment overdue' : stage === 'due_today' ? 'Maintenance due today' : 'Maintenance due soon',
      body: `${formatINR(balance)} for ${periodLabel(inv.period)}.`,
      route: 'Invoice',
      id: inv._id,
    }).catch((err) => logger.warn({ err: err.message }, 'Reminder failed'));
  }
}

async function runDaily(now = new Date()) {
  const key = `daily:${istDay(now)}`;
  if (!(await claim(key))) return;
  try {
    const societies = await Society.find({ status: 'active', 'billing.lateFeePaise': { $gt: 0 } }).select('_id').lean();
    let fees = 0;
    for (const s of societies) fees += await applyLateFees(s._id, now);
    const closed = await Poll.updateMany({ status: 'open', closesAt: { $lt: now } }, { status: 'closed' });
    await finish(key, 'done', `lateFees=${fees} pollsClosed=${closed.modifiedCount}`);
  } catch (err) {
    await finish(key, 'failed', err.message);
  }
}

async function tick() {
  const now = new Date();
  for (const job of [runAutoBilling, runReminders, runDaily, expireUnpaidOrders]) {
    try {
      await job(now);
    } catch (err) {
      logger.error({ job: job.name, err: err.message }, 'Scheduler job error');
    }
  }
}

function startScheduler() {
  if (timer) return;
  setTimeout(() => tick().catch(() => {}), 10_000).unref();
  timer = setInterval(() => tick().catch(() => {}), TICK_MS);
  timer.unref();
  logger.info('Background scheduler started');
}

function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Default platform categories (configuration, not records). Inserted only when a kind has none. */
const DEFAULT_CATEGORIES = {
  complaint: ['Water Supply', 'Electricity', 'Lift Maintenance', 'Plumbing & Drainage', 'Security', 'Cleaning & Sanitation', 'Parking', 'Waste Management', 'Common Area Maintenance', 'Road Damage', 'Other'],
  service: ['Plumber', 'Electrician', 'Housekeeping', 'Appliance Repair', 'Carpenter', 'Painting', 'Pest Control', 'Gardening'],
  marketplace: ['Furniture', 'Electronics', 'Home Appliances', 'Books', 'Vehicles', 'Kids & Toys', 'Sports & Fitness', 'Household', 'Other'],
  // Vendor products (skills/vendor-products); Master Admin can add / rename / hide them.
  product: ['Groceries', 'Fruits & Vegetables', 'Dairy & Bakery', 'Home & Kitchen', 'Personal Care', 'Electronics', 'Stationery', 'Other'],
};
const ICONS = { 'Water Supply': 'water', Electricity: 'flash', 'Lift Maintenance': 'swap-vertical', Security: 'shield-checkmark', Parking: 'car', Plumber: 'build', Electrician: 'flash', Furniture: 'bed', Electronics: 'phone-portrait', Books: 'book', Vehicles: 'bicycle' };

async function ensureDefaults() {
  const summary = {};
  for (const [kind, names] of Object.entries(DEFAULT_CATEGORIES)) {
    const count = await ServiceCategory.countDocuments({ kind, society: null });
    if (count) {
      summary[kind] = `kept ${count} existing`;
      continue;
    }
    await ServiceCategory.insertMany(names.map((name, i) => ({ kind, name, society: null, sortOrder: i, icon: kind === 'service' ? guessServiceIcon(name) : ICONS[name] })));
    summary[kind] = `inserted ${names.length}`;
  }
  // Service categories created before icons were selectable get the closest NIVASA icon (admins can change it).
  const legacy = await ServiceCategory.find({ kind: 'service', $or: [{ icon: { $exists: false } }, { icon: null }, { icon: { $nin: SERVICE_ICON_KEYS } }] }).select('name').lean();
  for (const c of legacy) await ServiceCategory.updateOne({ _id: c._id }, { icon: guessServiceIcon(c.name) });
  summary.serviceIconsUpgraded = legacy.length;
  return summary;
}

// ============================================================================================
// Entry point + command line. Usage:
//   node server.js                         start the API (default)
//   node server.js db:init                 sync indexes + insert default categories (if none)
//   node server.js create-super-admin --email you@example.com --name "Name"
//                                          password from SUPER_ADMIN_PASSWORD or a hidden prompt
//   node server.js check-secrets           fail if backend secrets leak into AddaApp/SocialPanel
//   node server.js dev:db                  local in-memory MongoDB on :27027 (dev only)
// ============================================================================================

// ---------------------------------------------------------------------------------- server
async function startServer() {
  await connectDatabase();
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV, otp: env.OTP_PROVIDER, payments: env.paymentsConfigured ? 'razorpay' : 'unavailable' }, 'AddaApp API listening');
  });
  server.headersTimeout = 65_000;
  server.requestTimeout = 60_000;
  if (env.JOBS_ENABLED) startScheduler();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down gracefully');
    stopScheduler();
    const force = setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 15_000);
    force.unref();
    server.close(async () => {
      await disconnectDatabase().catch(() => {});
      logger.info('Shutdown complete');
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => logger.error({ reason: reason?.message || String(reason) }, 'Unhandled promise rejection'));
}

// ---------------------------------------------------------------------------------- db:init
/** Idempotent: builds indexes and inserts default categories only when none exist. Creates no users or records. */
async function dbInit() {
  await connectDatabase();
  const synced = [];
  // Every registered model (newer ones like PartnerVisit are not in the `models` list); production has autoIndex off.
  for (const model of new Set([...Object.values(models), ...Object.values(mongoose.models)])) {
    if (model?.prototype instanceof mongoose.Model) {
      await model.syncIndexes();
      synced.push(model.modelName);
    }
  }
  console.log(`Indexes synced for ${synced.length} collections.`);
  console.log('Default categories:', await ensureDefaults());
  await mongoose.disconnect();
}

// ---------------------------------------------------------------------------------- create-super-admin
function cliArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => rl.output.write(s.includes(question) ? s : '*');
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

/** Server-side Super Admin bootstrap. No default password and no HTTP endpoint. Re-running resets the password. */
async function createSuperAdmin() {
  const email = cliArg('email')?.trim().toLowerCase();
  const name = cliArg('name')?.trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Provide --email <address>');
  let password = process.env.SUPER_ADMIN_PASSWORD;
  if (!password) {
    password = await promptHidden('New super admin password (min 10 chars, letters + numbers): ');
    const confirm = await promptHidden('Confirm password: ');
    if (password !== confirm) throw new Error('Passwords do not match');
  }
  validatePasswordStrength(password);

  await connectDatabase();
  let user = await User.findOne({ email });
  if (user && user.platformRole !== 'super_admin') {
    throw new Error('That email belongs to an existing non-admin account. Use a dedicated email for the super admin.');
  }
  const passwordHash = await hashPassword(password);
  if (user) {
    user.passwordHash = passwordHash;
    user.status = 'active';
    user.failedLoginCount = 0;
    user.lockedUntil = undefined;
    if (name) user.name = name;
    await user.save();
    await revokeAllSessions(user._id, 'password_reset_cli');
    console.log(`Super admin ${email} password reset; existing sessions revoked.`);
  } else {
    user = await User.create({ email, name: name || 'Platform Admin', passwordHash, platformRole: 'super_admin', status: 'active' });
    console.log(`Super admin ${email} created.`);
  }
  await audit({ user, ip: 'cli' }, { action: 'platform.super_admin_bootstrap', targetType: 'User', targetId: user._id, summary: email });
  await mongoose.disconnect();
}

// ---------------------------------------------------------------------------------- check-secrets
function checkSecrets() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const clientDirs = ['Adda_App', 'AddaApp', 'SocialPanel', 'Admin_Panel'].map((d) => path.join(root, d)).filter((d) => fs$1.existsSync(d));
  const SKIP = new Set(['node_modules', '.expo', 'android', 'ios', '.git', 'dist']);
  const PATTERNS = [
    [/mongodb(\+srv)?:\/\/[^\s'"]+/i, 'MongoDB connection string'],
    [/JWT_(ACCESS|REFRESH)_SECRET/, 'JWT secret variable'],
    [/PAYMENT_(SECRET_KEY|WEBHOOK_SECRET)/, 'Payment secret variable'],
    [/CASHFREE_(SECRET_KEY|APP_ID)/, 'Cashfree key variable'],
    [/OTP_PROVIDER_API_KEY|OTP_HASH_SECRET/, 'OTP secret variable'],
    [/KYC_ENCRYPTION_KEY/, 'KYC encryption key variable'],
    [/EXPO_PUBLIC_[A-Z_]*(SECRET|PASSWORD|MONGO)/, 'Secret exposed via EXPO_PUBLIC_'],
    [/VITE_[A-Z_]*(SECRET|PASSWORD|MONGO)/, 'Secret exposed via VITE_'],
  ];
  const findings = [];
  const walk = (dir) => {
    for (const entry of fs$1.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx?|tsx?|json|html)$/.test(entry.name) || entry.name.startsWith('.env')) {
        const text = fs$1.readFileSync(full, 'utf8');
        for (const [rx, label] of PATTERNS) if (rx.test(text)) findings.push(`${path.relative(root, full)}: ${label}`);
      }
    }
  };
  clientDirs.forEach(walk);
  if (findings.length) {
    console.error('Secret leak check FAILED:\n' + findings.map((f) => `  - ${f}`).join('\n'));
    process.exit(1);
  }
  console.log(`Secret leak check passed (${clientDirs.map((d) => path.basename(d)).join(', ') || 'no client dirs'}).`);
}

// ---------------------------------------------------------------------------------- dev:db
async function devDatabase() {
  if (env.isProd) throw new Error('dev:db is for local development only');
  const { MongoMemoryReplSet } = await import('mongodb-memory-server');
  const port = Number(process.env.DEV_DB_PORT || 27027);
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, name: 'rs0', storageEngine: 'wiredTiger' }, instanceOpts: [{ port }] });
  console.log(`Dev MongoDB ready: mongodb://127.0.0.1:${port}/?replicaSet=rs0  (data is discarded on exit)`);
  const stop = async () => {
    await replSet.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// ---------------------------------------------------------------------------------- dispatch
const COMMANDS = { 'db:init': dbInit, 'create-super-admin': createSuperAdmin, 'check-secrets': checkSecrets, 'dev:db': devDatabase };

// ADDA_NO_AUTOSTART lets the module be imported without starting anything.
if (!process.env.ADDA_NO_AUTOSTART) {
  const command = COMMANDS[process.argv[2]];
  Promise.resolve()
    .then(() => (command ? command() : startServer()))
    .catch(async (err) => {
      logger.fatal({ err: err.message }, command ? `${process.argv[2]} failed` : 'Failed to start server');
      if (command) console.error(`${process.argv[2]} failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

export { BCRYPT_ROUNDS, __setPaymentProvider, adminPasswordLogin, applyLateFees, applyToInvoice, audit, auditHash, balanceBefore, canTransition, cancelInvoice, completePasswordSetup$1 as completePasswordSetup, computeInvoiceLines, confirmCheckout, connectDatabase, createApp, createSession, defaultDueDate, disconnectDatabase, ensureDefaults, env, financialYear, flatOutstanding, generateInvoices, handleWebhook, hashPassword, initiateOnlinePayment, issuePasswordSetupToken, ledgerTotals, markCaptured, markFailed, models, nextSequence, otpStatus$1 as otpStatus, paymentAvailability, postLedgerEntry, recordOfflinePayment, requestGatewayRefund, requestOtp$1 as requestOtp, reverseLedgerEntry, reverseOfflinePayment, revokeAllSessions, revokeSession, rotateRefreshToken, signAccessToken, sumLines, unapplyFromInvoice, validatePasswordStrength, verifyOtp$1 as verifyOtp, verifyPassword };
