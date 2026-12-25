# Changelog

All notable changes to `medusa-payment-mpesa` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.3] - 2026-12-25

### Fixed
- Payments in any currency other than KES are now refused. Previously the amount was charged in KES without conversion, so a EUR 20 cart cost the shopper KES 20.
- README: documented that the package must also be listed under `plugins` for its API routes to load, and that the status route needs the publishable API key.

## [1.0.2] - 2026-12-25

### Security
- Fixed a payment bypass: a shopper could place an authorized order without paying by sending `result_code` in the payment session data, or by replaying an already-paid `checkout_request_id` while the STK Push was in flight. `authorizePayment` now always confirms with Daraja and only accepts the checkout issued for that session.
- A shopper can no longer set `mpesa_receipt_number`, which refunds use to choose the transaction to reverse.
- `/store/mpesa/callback` now rejects every request when `MPESA_WEBHOOK_SECRET` is not set. Pass the same value as the `webhook_secret` provider option.

### Changed
- Requires Medusa 2.6.0 or later.
- Payment sessions created before upgrading are not accepted; those shoppers must restart the M-Pesa payment step. Upgrade during a quiet period and check for shoppers who paid but had not placed their order.

## [1.0.0] - 2025-07-01

### Added
- Initial release as a standalone Medusa v2 plugin
- `AbstractPaymentProvider` implementation (`MpesaPaymentProviderService`)
- Daraja STK Push via `initiatePayment`
- STK Push status polling via `authorizePayment` and `getPaymentStatus`
- M-Pesa reversal (refund) support via `refundPayment`
- Phone number normalization: accepts `07XX`, `+254XX`, `254XX`, `7XX` formats
- Terminal failure code detection: `1032`, `1037`, `2001`, `1019`, `9999`
- Webhook handler via `getWebhookActionAndData` for Daraja STK callbacks
- Built-in API routes: `/store/mpesa/callback`, `/store/mpesa/status/:id`, `/store/mpesa/reversal-result`, `/store/mpesa/reversal-timeout`
- RSA PKCS1v15 security credential encryption for production reversals
- `sandbox` and `production` environment support
- Full TypeScript types exported (`MpesaOptions`)
