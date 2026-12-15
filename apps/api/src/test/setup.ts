// Test-only environment. Set before any module reads it (lib/auth.ts reads
// the JWT secrets at import). No real credentials, no network.
process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789abcdef0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789abcdef012345678";
process.env.EMAIL_VERIFICATION_SECRET = "test-verification-secret-0123456789abcdef";
process.env.SCENE_ASSET_PLATFORM_ADMIN_EMAILS = "admin@example.com";
delete process.env.RESEND_API_KEY;
