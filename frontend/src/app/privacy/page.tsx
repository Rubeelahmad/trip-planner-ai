"use client";

import PortalShell from "@/components/portal/PortalShell";

const LAST_UPDATED = "September 26, 2026";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-xl font-bold tracking-tight">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted">{children}</div>
    </section>
  );
}

export default function PrivacyPolicyPage() {
  return (
    <PortalShell>
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="text-sm font-semibold text-brand">Legal</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Privacy Policy</h1>
        <p className="mt-3 text-sm text-muted">Last updated: {LAST_UPDATED}</p>

        <p className="mt-6 text-sm leading-relaxed text-muted">
          Plan To Travel (&ldquo;Plan To Travel&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;, or &ldquo;our&rdquo;) provides an
          AI-powered trip planning service, including a website widget that
          travel agencies embed on their own sites and a WhatsApp-based
          assistant. This policy explains what information we collect, how
          we use it, and the choices you have. It applies whether you plan a
          trip directly on our site, through an agency&apos;s branded
          widget, or by messaging an agency&apos;s WhatsApp number.
        </p>

        <Section title="1. Information we collect">
          <p><strong className="text-foreground">Trip planning inputs.</strong> Destinations, dates, budget, traveler counts, and preferences you type into the planner, plus the flight, hotel, weather, and currency data we look up to answer you.</p>
          <p><strong className="text-foreground">Contact details.</strong> If you download an itinerary or submit an enquiry, we collect your name, email address, and phone number. If you message an agency over WhatsApp, we receive your WhatsApp ID, phone number, and the contents of your messages.</p>
          <p><strong className="text-foreground">Account and billing information.</strong> If you sign up as a travel agency, we collect your account email, agency profile details, and usage/credit activity. Payments are processed by Stripe; we store invoice and subscription records but never your full card number.</p>
          <p><strong className="text-foreground">Usage and device data.</strong> We automatically log session activity (e.g. when a conversation starts), IP address, browser type, and similar technical data to keep the service reliable and secure.</p>
        </Section>

        <Section title="2. How we use your information">
          <p>We use the information above to:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Generate and refine trip itineraries, flight and hotel results, and answer follow-up questions;</li>
            <li>Respond to WhatsApp messages and continue a conversation across messages;</li>
            <li>Send you the itinerary or quote you requested, by email or WhatsApp;</li>
            <li>Let a travel agency you contacted follow up with you about your enquiry;</li>
            <li>Operate agency accounts, billing, credits, and usage reporting;</li>
            <li>Maintain, secure, and improve the service, and detect abuse or fraud.</li>
          </ul>
        </Section>

        <Section title="3. How information is shared">
          <p>If you plan a trip or send a message through a specific travel agency&apos;s widget or WhatsApp number, that agency can see your enquiry, messages, and contact details in their dashboard so they can respond to you — this is the core purpose of the service.</p>
          <p>We share information with service providers who help us run Plan To Travel, including Stripe (payments), Meta/WhatsApp Cloud API (message delivery), and flight, hotel, weather, and currency data providers we query to build your itinerary. These providers only receive what they need to perform their function.</p>
          <p>We do not sell your personal information. We may disclose information if required by law, to protect our rights, or in connection with a merger, acquisition, or sale of assets, in which case we will ensure continued protection of your data.</p>
        </Section>

        <Section title="4. Data retention">
          <p>We retain trip searches, lead, and conversation records for as long as needed to provide the service and support the agency you contacted, and as required for legitimate business, accounting, or legal purposes. You may request deletion at any time as described below.</p>
        </Section>

        <Section title="5. Your choices and rights">
          <p>Depending on where you live, you may have the right to access, correct, export, or delete your personal information, and to object to or restrict certain processing. To exercise these rights, contact us using the details below and we will respond within a reasonable time.</p>
          <p>You can stop a WhatsApp conversation at any time by no longer messaging the number, and can ask the agency you contacted to remove your enquiry.</p>
        </Section>

        <Section title="6. Security">
          <p>We use reasonable technical and organizational measures — including encryption of sensitive credentials and access controls — to protect your information. No method of transmission or storage is completely secure, so we cannot guarantee absolute security.</p>
        </Section>

        <Section title="7. Children's privacy">
          <p>Plan To Travel is not directed to children under 16, and we do not knowingly collect personal information from them.</p>
        </Section>

        <Section title="8. Changes to this policy">
          <p>We may update this policy from time to time. We will post the revised version on this page with an updated &ldquo;Last updated&rdquo; date, and where changes are material, we will provide additional notice.</p>
        </Section>

        <Section title="9. Contact us">
          <p>
            If you have questions about this policy or how your information is handled, contact us at{" "}
            <a href="mailto:privacy@plantotravel.com" className="font-semibold text-brand hover:underline">
              privacy@plantotravel.com
            </a>
            .
          </p>
        </Section>
      </div>
    </PortalShell>
  );
}
