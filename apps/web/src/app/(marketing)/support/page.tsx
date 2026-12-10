import { PublicInfoPage } from "@/components/public-info-page";

export const metadata = { alternates: { canonical: "/support" }, title: "Support | Dekki", description: "Get help with Dekki and connected AI assistants." };

export default function SupportPage() {
  return (
    <PublicInfoPage title="How can we help?">
      <section>
        <p>Dekki is operated by Dekki Inc. For account, billing, privacy, or integration help, email <a href="mailto:info@dekki.ai">info@dekki.ai</a>.</p>
        <p>If you can sign in, choose Send feedback in the account menu to report a bug or request a feature, and follow our reply in your inbox. In the phone app, it’s in Settings → Feedback.</p>
        <p>Include the feature or assistant you are using, what happened, and when it happened. Never send passwords, access tokens, or sensitive study content.</p>
      </section>
      <section>
        <h2>Connecting an AI assistant</h2>
        <p>Dekki Pro is required. Follow the <a href="/integrations">connection instructions</a>, sign in to Dekki, and approve the requested access. If a connection expires or fails, disconnect and reconnect it in your assistant.</p>
      </section>
      <section>
        <h2>Managing access and subscriptions</h2>
        <p>Revoke an assistant’s access in Dekki → Settings → Connections. This does not cancel your subscription. Manage billing through the platform where you subscribed.</p>
        <p>For privacy requests or help deleting your account, contact <a href="mailto:info@dekki.ai">info@dekki.ai</a>.</p>
      </section>
    </PublicInfoPage>
  );
}
