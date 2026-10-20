# Paddle go-live checklist (sandbox → production)

Paddle is the platform's **only** payment gateway: flight and hotel booking payments, WhatsApp payment links, agency plan and credit billing. Stripe code is dormant behind `ALLOW_STRIPE` (off by default; see [config.py](../app/config.py)). With it off, `stripe_enabled` is false everywhere, `BOOKING_PAYMENT_GATEWAY` is forced to `paddle`, and the admin primary-gateway toggle rejects Stripe. All customer payments are created through [payments.py](../app/platform/payments.py).

## 0. Get Paddle's approval first (blocker)

Paddle is a merchant of record built for software and digital products, and its acceptable-use policy restricts physical goods and services unrelated to software. Airline tickets and hotel stays are not named explicitly, so **approval is a judgement call by Paddle**.

- [ ] Describe the business to Paddle in writing (travel booking platform for agencies, tickets issued through Duffel) and get a written yes for selling flights and hotels. Do not go live without it.
- [ ] Confirm the tax category with Paddle. Bookings are currently created with `tax_category: "saas"` in [paddle_gateway.py](../app/platform/paddle_gateway.py); Paddle may require a different category or reject it for travel.
- [ ] If Paddle declines: set `ALLOW_STRIPE=true`, `BOOKING_PAYMENT_GATEWAY=stripe`, add the Stripe keys, and re-run this checklist for Stripe.

## 1. Paddle account (live)

- [ ] Business verification complete; live account approved.
- [ ] Domain approved under Checkout settings (the public website domain).
- [ ] Default payment link set to `https://<your-domain>/pay` (a real, verified page; it opens the Paddle overlay from `?_ptxn=`).
- [ ] Terms of Service, Privacy and Refund pages live and linked from the footer.
- [ ] Payment methods and currencies enabled; settlement currency and payout bank set.

## 2. Credentials (live values replace the sandbox ones)

- [ ] `PADDLE_ENVIRONMENT=production`
- [ ] `PADDLE_API_KEY` — live server key (Developer tools → Authentication).
- [ ] `PADDLE_CLIENT_SIDE_TOKEN` — live client token (starts `live_`).
- [ ] `PADDLE_WEBHOOK_SECRET` — from the live notification destination below.
- [ ] Production startup refuses to run unless the three above are set and the environment is `production` ([hardening.py](../app/platform/hardening.py)).

## 3. Webhook

- [ ] Notification destination: `https://<api-domain>/api/paddle/webhook` (check the route in [paddle_webhook.py](../app/platform/routers/paddle_webhook.py)).
- [ ] Events subscribed: `transaction.completed` (and refund/adjustment events if used).
- [ ] Send a test event; confirm it is verified and a lead flips to booked.

## 4. Dry run in production

- [ ] One real low-value booking with a company card: payment completes, webhook fires, Duffel order is issued, confirmation email/WhatsApp arrives, passenger data is purged.
- [ ] Refund that booking from the dashboard; confirm the Paddle refund and ledger entry.
- [ ] Check the amount: card charged `customer_facing`, ledger shows provider base, markup and 1% platform fee.
- [ ] Agency plan purchase and credit top-up each complete through Paddle.
- [ ] A WhatsApp booking sends a link to the public `/pay` page (never localhost).

## 5. Infrastructure

- [ ] `PUBLIC_WEB_BASE_URL` and `FRONTEND_BASE_URL` are the public https origin; `PUBLIC_API_BASE_URL` set.
- [ ] Duffel is on the **live** token, not the sandbox one (a live Paddle charge with a test Duffel order would take real money and issue no ticket).
- [ ] Sandbox keys removed from the production `.env`.
