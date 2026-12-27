# Sika Responsive Audit (Step 0 Baseline)

- **Generated**: 2026-12-27T00:17:10.742Z
- **Viewports**: 320x568 (Small phone), 360x800 (Common Android), 390x844 (iPhone), 430x932 (Large phone), 768x1024 (Tablet portrait), 1024x768 (Tablet landscape), 1280x800 (Laptop), 1920x1080 (Desktop)
- **Screenshots folder**: `tests/responsive/screenshots/`
- **Note**: No hosted `/checkout` or `/pay/[slug]` route exists in `apps/web/src/app` yet (payment links are managed under `/dashboard/payment-links`); checkout responsiveness will be audited/built when hosted checkout is added.

## Summary

- **Total route × viewport checks**: 208
- **Passed (no horizontal scroll or overflowing elements)**: 200
- **Failed**: 8 (5 with horizontal scroll)
- **Checks with tap targets < 44×44px**: 116
- **Checks with text < 12px**: 0

## Page × Viewport Matrix

| Route | Role | 320x568 | 360x800 | 390x844 | 430x932 | 768x1024 | 1024x768 | 1280x800 | 1920x1080 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `/` | public | PASS (tap(4)) | PASS (tap(4)) | PASS (tap(4)) | PASS (tap(4)) | PASS (tap(5)) | PASS (tap(5)) | PASS (tap(5)) | PASS (tap(5)) |
| `/developers` | public | **FAIL** (hScroll(324), ovf(8)) | **FAIL** (ovf(1)) | PASS | PASS | PASS | PASS | PASS | PASS |
| `/contact` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/partners/apply` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/login` | public | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/signup` | public | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/developers/signup` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/reset-password` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/verify-email` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/unsubscribe` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/terms` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/privacy` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/control/invite?token=audit-preview` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/this-route-does-not-exist-404` | public | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| `/dashboard` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/activate` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/payments` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/payments/SK-6HH8-TPCP` | merchant | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) | PASS (tap(2)) |
| `/dashboard/payment-links` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/payouts` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/developers` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/team` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/dashboard/settings/security` | merchant | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/console` | developer | **FAIL** (hScroll(488), ovf(4)) | **FAIL** (hScroll(488), ovf(4)) | **FAIL** (hScroll(488), ovf(4)) | **FAIL** (hScroll(488), ovf(4)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/control` | control | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | PASS (tap(1)) | **FAIL** (ovf(1), tap(1)) | **FAIL** (ovf(1), tap(1)) | PASS (tap(1)) | PASS (tap(1)) |
| `/control/settings/staff` | control | PASS (tap(5)) | PASS (tap(5)) | PASS (tap(5)) | PASS (tap(5)) | PASS (tap(6)) | PASS (tap(6)) | PASS (tap(6)) | PASS (tap(6)) |

## Worst Problems by Page

### `/`
- **Tap targets < 44×44px** (320x568): a("Terms (draft)") 71x32; a("Privacy (draft)") 77x32; a("Contact") 45x32; a("Partners") 48x32

### `/developers`
- **Horizontal scroll** at `320x568`: `scrollWidth=324` > `innerWidth=320`
- **Overflowing elements** (320x568): div("Sika DevelopersHomeGet Test API ") scrollW=324>clientW=320; main("Developer Portal · OpenAPI 3.1.0") scrollW=324>clientW=320; section("API Reference (Sika Payment Aggr") scrollW=308>clientW=288; div("API Reference (Sika Payment Aggr") scrollW=307>clientW=286; div("post/v1/paymentsCreate a payment") scrollW=287>clientW=246

### `/login`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/signup`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/activate`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/payments`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/payments/SK-6HH8-TPCP`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28; a("← Back to Payments") 139x20

### `/dashboard/payment-links`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/payouts`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/developers`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/team`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/dashboard/settings/security`
- **Tap targets < 44×44px** (320x568): a("Sika") 70x28

### `/console`
- **Horizontal scroll** at `320x568`: `scrollWidth=488` > `innerWidth=320`
- **Overflowing elements** (320x568): div("SIKA DEVELOPER CONSOLE — Sandbox") scrollW=488>clientW=320; header("Sika ConsoleAudit Studio 1798330") scrollW=488>clientW=320; div("Sika ConsoleAudit Studio 1798330") right=488>320; select("Audit Studio 17983304472721913 (") right=488>320

### `/control`
- **Tap targets < 44×44px** (320x568): a("Sika Control") 135x28

### `/control/settings/staff`
- **Tap targets < 44×44px** (320x568): input 18x18; input 18x18; input 18x18; input 18x18; input 18x18
