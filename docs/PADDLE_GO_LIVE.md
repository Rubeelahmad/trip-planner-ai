# Paddle go-live checklist (sandbox to production): agency software billing only

Paddle bills the **agencies' software**: plan subscriptions and credit packs. It is **not** used for travel. Paddle's acceptable-use policy lists "Travel Services, including but not limited to reservation services" as a prohibited product, so a traveller's flight or hotel payment, a travel refund and a cancellation never go through Paddle (the code enforces this: see [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md)). Do not describe travel sales as a software purchase to Paddle or anyone else.

Stripe code is dormant behind `ALLOW_STRIPE` (off by default; see [config.py](../app/config.py)) and is the alternative for agency billing.

## 0. Make sure Paddle only sees software sales

- [ ] Describe the business to Paddle accurately: a software platform that agencies subscribe to (plans, credit packs). Travel bookings are not sold through Paddle.
- [ ] Confirm `TRAVEL_PAYMENT_PROVIDER` is not related to Paddle (it cannot be: the setting accepts `none`, `sandbox` or `stripe`).
- [ ] Confirm the tax category with Paddle for software subscriptions ([paddle_gateway.py](../app/platform/paddle_gateway.py) creates agency invoices as `tax_category: "saas"`).

## 1. Paddle account (live)

- [ ] Business verification complete; live account approved.
- [ ] Domain approved under Checkout settings (the public website domain).
- [ ] Terms of Service, Privacy and Refund pages live and linked from the footer (the agency refund policy at `/refund-policy` covers plan and credit-pack purchases).
- [ ] Payment methods and currencies enabled; settlement currency and payout bank set.

## 2. Credentials (live values replace the sandbox ones)

- [ ] `PADDLE_ENVIRONMENT=production`
- [ ] `PADDLE_API_KEY`: live server key (Developer tools, Authentication).
- [ ] `PADDLE_CLIENT_SIDE_TOKEN`: live client token (starts `live_`).
- [ ] `PADDLE_WEBHOOK_SECRET`: from the live notification destination below.
- [ ] Production start-up refuses to run unless the three above are set and the environment is `production` ([hardening.py](../app/platform/hardening.py)).

## 3. Webhook

- [ ] Notification destination: `https://<api-domain>/api/paddle/webhook` (the route in [paddle_webhook.py](../app/platform/routers/paddle_webhook.py)).
- [ ] Events subscribed: `transaction.completed`, `transaction.paid`, `transaction.payment_failed` and `adjustment.updated` (agency refunds).
- [ ] Send a test event; confirm it is verified and an agency invoice is marked paid.

## 4. Dry run in production

- [ ] An agency plan purchase and a credit top-up each complete through Paddle, credits are added once, and the invoice is paid.
- [ ] An agency refund request for one of them completes and the credits are adjusted.
- [ ] No booking, refund or payment link for travel references Paddle anywhere (the Bookings tables show the travel payment provider, never Paddle).

## 5. Infrastructure

- [ ] `FRONTEND_BASE_URL` is the public https origin; `PUBLIC_API_BASE_URL` set.
- [ ] Sandbox keys removed from the production `.env`.

## Travel payments are a separate decision

Online travel checkout stays off (`TRAVEL_PAYMENT_PROVIDER=none`) until a payment arrangement has been chosen and verified. What Duffel supports, the blockers and the next steps are in [TRAVEL_PAYMENT_ARCHITECTURE.md](TRAVEL_PAYMENT_ARCHITECTURE.md) and, for Super Admin, Finance > Payment arrangement.
