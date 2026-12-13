// Public privacy policy, terms and support pages for the Cold Beer app. The App Store listing links
// here, and the app's own Terms screen carries the same terms. Keep both in step when either changes.
import { Router } from "express";

const router = Router();
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const SUPPORT = "customerservice@wewantcoldbeer.com";
const DELETE_URL = "https://tenvo.app/delete-account/cold-beer";
const UPDATED = "December 13, 2026";
type Section = [title: string, ...paragraphs: string[]];

function page(title: string, intro: string, sections: Section[]) {
  const mail = (s: string) => esc(s).replace(esc(SUPPORT), `<a href="mailto:${SUPPORT}">${SUPPORT}</a>`).replace(esc(DELETE_URL), `<a href="${DELETE_URL}">${DELETE_URL}</a>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Cold Beer</title><meta name="description" content="${esc(intro)}">
<style>body{margin:0;background:#0b0b0b;color:#efe7d6;font:18px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-text-size-adjust:100%}*{box-sizing:border-box}main{max-width:720px;margin:auto;padding:40px 22px 72px}a{color:#a8e6ff;text-underline-offset:4px}a:focus-visible{outline:3px solid #a8e6ff;outline-offset:3px}nav{display:flex;flex-wrap:wrap;gap:4px 22px}nav a{padding:10px 0;min-height:44px}.brand{font-weight:800;letter-spacing:.14em;font-size:14px;color:#a8e6ff}h1{font-size:clamp(30px,6vw,44px);line-height:1.1;margin:28px 0 8px}h2{font-size:20px;margin:0 0 8px}section{border-top:1px solid #2a2a2a;padding:22px 0}p,li{color:#cfc8ba;margin:0 0 12px;max-width:66ch}.meta{color:#8d877b;font-size:15px}footer{border-top:1px solid #2a2a2a;padding-top:22px}</style></head>
<body><main><div class="brand">COLD BEER</div><nav aria-label="Cold Beer pages"><a href="/cold-beer/privacy">Privacy policy</a><a href="/cold-beer/terms">Terms of use</a><a href="/cold-beer/support">Support</a></nav>
<h1>${esc(title)}</h1><p class="meta">Last updated ${UPDATED}</p><p>${mail(intro)}</p>
${sections.map(([t, ...ps]) => `<section><h2>${esc(t)}</h2>${ps.map((p) => `<p>${mail(p)}</p>`).join("")}</section>`).join("")}
<footer><p>Questions? Email <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p></footer></main></body></html>`;
}

const privacy: Section[] = [
  ["Who we are", "The Cold Beer app is run by Cold Beer. Resident LLC provides the Tenvo software platform that hosts member accounts and sends sign-in codes and notifications on Cold Beer’s behalf."],
  ["What we collect", "Account details you give us: your mobile number, your first name and confirmation that you’re 21 or older; and, if you add them, your email address and ZIP code.", "Your choices: whether you want email or text offers (with the wording you agreed to and when), which notification topics you want, and app activity such as favorite bars and event RSVPs.", "Technical details: a push notification token if you allow notifications, and basic request logs (such as IP address and time) used for security and rate limiting.", "App usage: which screens you open, taps such as directions, favorites and RSVPs, the steps of signing up, your app version and phone type, and a random ID created when you install the app. If you’re signed in, this is linked to your account. It never includes your location, your phone number or anything you type, and it isn’t used for advertising or shared with advertisers."],
  ["Location", "If you allow location, the app uses it on your phone to show bars near you and sort them by distance. If you’re signed in and haven’t entered a ZIP code, the app works out your ZIP code on your phone and saves only that ZIP code to your account. Your exact location isn’t sent to or stored by Cold Beer. You can change or remove the ZIP code any time in Account."],
  ["How we use it", "To create and secure your account and sign you in with a text message code; to show you readings, events and updates; to send the notifications you chose; and, only if you opted in, to send news and offers by email or text. We also use it to understand how many people use the app, which features they use, where sign-up gets stuck and from which areas (by ZIP code), so we can improve the app, and to keep the service safe."],
  ["Texts and emails", "Sign-in codes are sent only when you ask for one. Marketing texts and emails are sent only if you opted in. Reply STOP to any text to stop texts, or HELP for help. Every marketing email has an unsubscribe link. You can change these choices in the app under Account at any time. Opting in is not a condition of any purchase."],
  ["Who we share it with", "We don’t sell your personal information or share it for cross-context behavioral advertising. We share it only with service providers that run the app for us: Resident LLC (Tenvo platform and hosting), Twilio (text messages), Apple and Expo (push notifications), our email provider, and Sentry (error reports from our servers, which don’t include your account details). They may use it only to provide their service. We may also disclose information if the law requires it."],
  ["How long we keep it", "We keep your account information while your account is open. App usage records are kept for up to 400 days. When you delete your account, we delete your profile, preferences, favorites and RSVPs, and your app usage records are no longer linked to you. Records of your marketing consent and opt-outs may be kept for as long as the law requires, to prove we honored your choices."],
  ["Deleting your account", "In the app, go to Account › Delete account and confirm with a text message code. Your account is removed right away. On the web, go to https://tenvo.app/delete-account/cold-beer and sign in with your account to delete it. You can also email customerservice@wewantcoldbeer.com from the email on your account and we’ll delete it for you."],
  ["Your rights", "Depending on where you live (including California), you may have the right to know what we collect, get a copy, correct it, delete it, and opt out of marketing. To make a request, email customerservice@wewantcoldbeer.com. We won’t treat you differently for using these rights."],
  ["Age", "The app is for people 21 and older. We don’t knowingly collect information from anyone under 21. If you think someone under 21 has created an account, email us and we’ll delete it."],
  ["Security", "Sign-in uses one-time codes, not passwords. Sessions are stored securely on your phone, and data is encrypted in transit. No system is perfectly secure, but we work to protect your information."],
  ["Changes", "If we change this policy, we’ll update the date at the top. If the change is significant, we’ll tell you in the app."],
  ["Contact", "Email customerservice@wewantcoldbeer.com with any privacy question or request."],
];

const terms: Section[] = [
  ["Who we are", "The Cold Beer app is run by Cold Beer (“we”, “us”). By creating an account or using the app, you agree to these terms. If you don’t agree, please don’t use the app."],
  ["You must be 21 or older", "The app is about bars and beer. You must be at least 21 years old to create an account."],
  ["Your account", "You sign in with your mobile number and a one-time code we text you. Keep your phone secure. You’re responsible for activity on your account. Give us accurate details, and keep them up to date in Account."],
  ["Temperature readings", "Readings come from the Professional Beer Inspector’s visits. They show what was measured at the time of the visit. A bar’s beer may be warmer or colder on another day. Readings are for fun and general information, not a guarantee."],
  ["Bars and events", "Bars on the map are independent businesses. Unless we say otherwise, they aren’t owned by or partnered with Cold Beer. Event details can change. Check with the venue before you go."],
  ["Drink responsibly", "Never drink and drive. Follow the law and the rules of each venue. You’re responsible for your own choices."],
  ["Texts and emails", "If you opt in, we send news and offers by text or email. Opting in is optional and is not a condition of any purchase. Message frequency varies, and message and data rates may apply. Reply STOP to stop texts or HELP for help. Use the unsubscribe link to stop emails. You can also change these choices any time in Account. Sign-in codes are sent only when you ask for one."],
  ["Notifications", "If you allow notifications, we send alerts about the topics you choose in Account. You can turn them off in Account or in your phone’s Settings."],
  ["Acceptable use", "Don’t misuse the app. That includes trying to break or overload it, getting into other people’s accounts, copying its content in bulk, or using it for anything unlawful."],
  ["Our content", "The app, its design, readings, photos and videos belong to Cold Beer or its licensors. You may use them for your own personal, non-commercial use."],
  ["Privacy", "Our privacy policy at tenvo.app/cold-beer/privacy explains what we collect and how we use it."],
  ["Ending your account", "You can delete your account any time in Account › Delete account. We may suspend accounts that break these terms."],
  ["No warranty", "The app is provided “as is” and “as available”. We don’t promise it will always be accurate, available or free of errors."],
  ["Limit of liability", "To the fullest extent the law allows, Cold Beer isn’t liable for indirect or consequential losses arising from your use of the app. Our total liability for any claim is limited to $100."],
  ["Changes", "We may update these terms. When we do, we’ll change the date at the top. If you keep using the app after a change, you accept the new terms."],
  ["Governing law", "These terms are governed by the laws of the State of California."],
];

const support: Section[] = [
  ["Contact us", "Email customerservice@wewantcoldbeer.com. We usually reply within two business days."],
  ["I didn’t get my sign-in code", "Check that you typed a US mobile number. Wait 30 seconds, then tap “Send a new code”. Codes can be delayed by your carrier. If you replied STOP to us before, reply START to receive texts again."],
  ["I got a new phone number", "Sign in with your old number if you still have it, then change it in Account › Mobile. If you no longer have the old number, email us."],
  ["How do I stop texts or emails?", "Reply STOP to any marketing text, use the unsubscribe link in any email, or turn off offers in Account › Offers and news."],
  ["How do I turn notifications on or off?", "Go to Account › Notifications to choose topics, or change Cold Beer’s notifications in your iPhone’s Settings."],
  ["How do I delete my account?", "Go to Account › Delete account and confirm with a text message code. You can also delete it on the web at https://tenvo.app/delete-account/cold-beer, or email us from the email on your account."],
  ["A reading looks wrong", "Readings are taken in person by the Professional Beer Inspector and dated. Tell us the bar and what you saw, and we’ll take a look."],
];

const send = (html: string) => (_req: unknown, res: import("express").Response) => {
  res.set({ "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" }).type("html").send(html);
};
router.get(["/cold-beer/privacy", "/cold-beer/privacy-policy"], send(page("Privacy policy", "How the Cold Beer app collects, uses and protects your information.", privacy)));
router.get(["/cold-beer/terms", "/cold-beer/terms-of-use"], send(page("Terms of use", "The terms for using the Cold Beer app.", terms)));
router.get(["/cold-beer/support", "/cold-beer"], send(page("Support", "Help with the Cold Beer app. Email customerservice@wewantcoldbeer.com any time.", support)));
export default router;
