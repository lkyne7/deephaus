import { PublicInfoPage } from "@/components/public-info-page";

export const metadata = { alternates: { canonical: "/privacy" }, title: "Privacy Policy | Dekki" };

const sections = [
  {
    "heading": "Who we are",
    "paragraphs": [
      "Dekki Inc operates Dekki, a flashcard and spaced-repetition learning service, including its website, mobile applications, and connected AI tools. This policy explains how we handle personal information through those services. Contact us about privacy at **info@dekki.ai**."
    ]
  },
  {
    "heading": "Information we collect",
    "paragraphs": [
      "- **Account information:** email address, account identifiers, profile details you provide, sign-in information, and university-verification information if used. - **Learning content:** documents, text, links, audio, video, images, imported decks, flashcards, tags, and other material you choose to provide or generate. - **Study activity:** review answers or grades you submit, scheduling information, progress, settings, and usage of learning features. - **Billing information:** plan, subscription status, purchase identifiers, and billing events received from payment providers. Payment providers collect the payment details needed for checkout under their own notices. - **Technical information:** device and browser information, IP addresses, request and error logs, feature interactions, and information stored in cookies or local storage. When enabled, product analytics may include page views, interaction events, error reports, and session replay. Signed-in analytics can be associated with your account identifier, email address, and name. - **Support, feedback, and connections:** messages you send us; bug reports, feature requests, and other feedback, including any screenshots you attach, and details that help us look into them, such as your account email, the page you were on, your app version, your device or browser, and your screen size; your votes on ideas; authorizations you grant to connected services; and credentials or tokens needed to maintain those connections."
    ]
  },
  {
    "heading": "How we use information",
    "paragraphs": [
      "We use information to create and secure accounts; store and synchronize learning content; generate or edit study material when requested; schedule reviews; display progress; administer subscriptions; provide support; diagnose problems; understand and improve use of the service; prevent misuse; and meet applicable obligations.",
      "We also use learning content and study activity to develop, train, and evaluate Dekki's own models, such as the memory model that predicts what you remember and schedules your reviews. This includes the text of your cards and your review history: grades, answer times, intervals, and whether you used a hint or an explanation. This applies to every account by default, as set out in our Terms. You can ask us to stop using your information for model training at any time by contacting info@dekki.ai, and doing so does not change your access to Dekki. After you ask, or after you delete your account, we leave your information out of later training. Models that were already trained are not changed.",
      "Where applicable law requires a legal basis, we rely on providing the service under our agreement with you, legitimate interests in operating, securing, and improving the service, including model training, where permitted, compliance with legal obligations, and consent where required. You may withdraw consent for optional processing without changing the lawfulness of earlier processing."
    ]
  },
  {
    "heading": "AI features and connected assistants",
    "paragraphs": [
      "When you request an AI feature in Dekki, relevant content and instructions may be sent to the providers used to perform that feature, such as Anthropic and OpenAI for language processing, OpenAI for transcription, ElevenLabs for text-to-speech, and Mistral for document extraction. Avoid submitting content you are not authorized to share. AI-generated material may be inaccurate.",
      "When you connect Dekki to ChatGPT, Claude, Cursor, or another MCP client, you authorize that host to access your Dekki account within the approved scopes:",
      "- **Study access** reads decks, cards, and learning statistics and can record review grades that change your study schedule. - **Write access** creates, edits, renames, or deletes supported learning content.",
      "The host receives the results of its authorized tool calls. Dekki receives the content and parameters the host submits to those tools, such as cards you ask it to save. Connecting does not itself give Dekki access to your entire chat history. A host may include conversation content in a tool request you authorize. The host's own terms and privacy policy govern its handling of information.",
      "You can revoke a connection in Dekki's MCP connections settings. Revocation stops subsequent authorized access but does not remove data already held by a host. Contact that host or use its controls to manage those copies."
    ]
  },
  {
    "heading": "When information is shared",
    "paragraphs": [
      "Information is processed by service providers that help us host, secure, deliver, and support Dekki. Depending on the features used, these include Supabase for authentication, database and storage; Vercel and Render for hosting and processing; PowerSync for synchronization; Anthropic, OpenAI, ElevenLabs and Mistral for requested AI features; Cloudflare Turnstile for bot protection at sign-in; RevenueCat, Stripe, and applicable app stores for subscriptions; Resend for email; PostHog for analytics and diagnostics; and Slack for alerting our team to new feedback.",
      "Feedback you send is visible to you and our team, not to other users. We may email you about it at your account email. When you send it, we may post an alert to our team's Slack workspace with your account email, your message, the app and page you sent it from, and the number of screenshots. The alert does not include the screenshots themselves. If we take up a feature request, we may publish the idea in our own words, without naming you, for others to vote on. Other users see how many votes an idea has, not who voted. Please leave out of messages and screenshots anything you do not want us to see.",
      "We also share information with integrations you choose to connect and make content available to others when you explicitly publish or share it. Information may be disclosed where legally required, to protect rights and security, or in connection with a business transaction subject to applicable protections."
    ]
  },
  {
    "heading": "Storage, retention, and deletion",
    "paragraphs": [
      "We retain account and learning information to provide the service while your account remains active. You can delete supported content and request account deletion through the service or contact info@dekki.ai. Deletion may require processing time and verification of your identity. Some records may be retained where needed for legal, billing, fraud-prevention, or dispute-resolution purposes. Backup and operational copies may persist until removed under the applicable retention schedule.",
      "When you delete a card or a deck, its content is deleted. We keep the record of the reviews you made on it, such as grades, answer times, and scheduling, without the card's text, and use it for the model training described above. This record is deleted when you delete your account, or earlier if you ask us at info@dekki.ai.",
      "We keep your feedback, screenshots, and votes while your account is active, and delete them from Dekki when you delete your account. You can ask us to delete them sooner at info@dekki.ai. Alerts already posted to our team's Slack workspace, and emails between us, are kept separately, and you can ask us to delete those too. Ideas we have published in our own words may remain.",
      "Downloaded or cached study material can remain on your devices. Copies already exported, shared, or received by another service are managed separately from your Dekki account. Uninstalling an application does not by itself delete a cloud account or cancel an app-store subscription.",
      "Our providers may process information outside your province, state, or country, including in the United States. Contact us for information about the transfer arrangements and protections that apply to your account."
    ]
  },
  {
    "heading": "Security and your choices",
    "paragraphs": [
      "We use access controls and other technical and organizational measures to protect information. MCP authorization codes and tokens are stored as hashes. No service can guarantee absolute security; protect your account and revoke connections you no longer use.",
      "Depending on your location, you may have rights to access, correct, delete, or obtain a copy of personal information; withdraw consent; object to or restrict processing; and complain to a privacy regulator. Contact info@dekki.ai to make a request. We may verify your identity and will respond according to applicable law. We do not charge a fee or restrict service for exercising a right except as permitted by law.",
      "Browser controls can manage cookies and local storage, although disabling essential storage may prevent sign-in or offline features from working. Contact us about optional analytics choices. You can contact info@dekki.ai to withdraw consent for optional processing or request assistance with your privacy choices."
    ]
  },
  {
    "heading": "Children",
    "paragraphs": [
      "Dekki accounts are intended for users aged 13 and older, subject to the additional eligibility requirements in our Terms and applicable local law. We do not currently offer accounts for children under 13. If you believe a child has provided personal information without an appropriate basis, contact info@dekki.ai so we can investigate and take appropriate action."
    ]
  },
  {
    "heading": "Changes and contact",
    "paragraphs": [
      "We will update this policy as the service changes and identify the effective date of each published version. Where required, we will provide additional notice or seek consent for material changes. Privacy questions and requests should be sent to **Dekki Inc \u2014 info@dekki.ai**.",
      "Registered office: DEKKI INC., 308-17 Dundonald St., Toronto, ON M4Y 0E4, Canada."
    ]
  }
];

export default function Page() {
  return <PublicInfoPage title="Privacy Policy"><p>Effective December 10, 2026</p>{sections.map(section => <section key={section.heading}><h2>{section.heading}</h2>{section.paragraphs.map((text, index) => <p key={index} style={{ whiteSpace: "pre-line" }}>{text.replaceAll("**", "")}</p>)}</section>)}</PublicInfoPage>;
}
