/**
 * Is this a scam? All of the logic, with the network handed in, so it runs the
 * same on Cloudflare (worker.mjs) and in the tests.
 *
 * It reads a pasted message the way a careful friend would: what the words are
 * asking for, where each link really goes (following short links and
 * redirects), how old that website is, whether it borrows a bank's or the
 * government's name, and whether it is on a public list of phishing pages.
 * Nothing is kept: the message is read, answered and forgotten.
 */

export const MAX_TEXT = 5000;
export const MAX_LINKS = 4;
export const MAX_HOPS = 8;
const PAGE_BYTES = 200 * 1024;
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- tables

/**
 * Real websites, by the name a scam borrows. A host is official when it is one
 * of these or ends in "." plus one. Lowercase; `token` is what is looked for
 * in a lookalike host.
 */
export const BRANDS = [
  { token: 'sbi', name: 'SBI', sites: ['sbi.co.in', 'onlinesbi.sbi', 'sbi', 'sbicard.com', 'onlinesbi.com', 'sbi.bank.in'] },
  { token: 'yono', name: 'SBI YONO', sites: ['sbi.co.in', 'onlinesbi.sbi', 'sbi', 'sbi.bank.in'] },
  { token: 'hdfc', name: 'HDFC Bank', sites: ['hdfcbank.com', 'hdfc.com', 'hdfcbank.net', 'hdfc.bank.in', 'hdfcbank.bank.in'] },
  { token: 'icici', name: 'ICICI Bank', sites: ['icicibank.com', 'icici.bank.in', 'icicidirect.com', 'iciciprulife.com', 'icicilombard.com'] },
  { token: 'axis', name: 'Axis Bank', sites: ['axisbank.com', 'axis.bank.in', 'axisbank.bank.in'] },
  { token: 'kotak', name: 'Kotak', sites: ['kotak.com', 'kotak.bank.in', 'kotaksecurities.com'] },
  { token: 'pnb', name: 'Punjab National Bank', sites: ['pnbindia.in', 'pnb.bank.in', 'pnb.co.in'] },
  { token: 'baroda', name: 'Bank of Baroda', sites: ['bankofbaroda.in', 'bankofbaroda.com', 'bankofbaroda.bank.in'] },
  { token: 'canara', name: 'Canara Bank', sites: ['canarabank.com', 'canarabank.in', 'canarabank.bank.in'] },
  { token: 'paytm', name: 'Paytm', sites: ['paytm.com', 'paytm.me', 'paytmbank.com', 'paytmmoney.com', 'paytm.in'] },
  { token: 'phonepe', name: 'PhonePe', sites: ['phonepe.com'] },
  { token: 'gpay', name: 'Google Pay', sites: ['pay.google.com', 'gpay.app.goo.gl'] },
  { token: 'bhim', name: 'BHIM / NPCI', sites: ['npci.org.in', 'bhimupi.org.in'] },
  { token: 'npci', name: 'NPCI', sites: ['npci.org.in', 'bhimupi.org.in'] },
  { token: 'amazon', name: 'Amazon', sites: ['amazon.in', 'amazon.com', 'amzn.to', 'amzn.in', 'amzn.eu', 'a.co', 'amazonpay.in', 'amazon.co.uk'] },
  { token: 'flipkart', name: 'Flipkart', sites: ['flipkart.com', 'fkrt.it', 'fkrt.co', 'fkrt.cc'] },
  { token: 'meesho', name: 'Meesho', sites: ['meesho.com', 'msho.in'] },
  { token: 'myntra', name: 'Myntra', sites: ['myntra.com', 'myntr.it'] },
  { token: 'indiapost', name: 'India Post', sites: ['indiapost.gov.in', 'ippbonline.com'] },
  { token: 'ippb', name: 'India Post Payments Bank', sites: ['ippbonline.com', 'indiapost.gov.in'] },
  { token: 'bluedart', name: 'Blue Dart', sites: ['bluedart.com'] },
  { token: 'delhivery', name: 'Delhivery', sites: ['delhivery.com'] },
  { token: 'fedex', name: 'FedEx', sites: ['fedex.com'] },
  { token: 'dhl', name: 'DHL', sites: ['dhl.com', 'dhl.co.in'] },
  { token: 'irctc', name: 'IRCTC', sites: ['irctc.co.in', 'irctc.com', 'irctctourism.com'] },
  { token: 'incometax', name: 'the Income Tax Department', sites: ['incometax.gov.in', 'incometaxindia.gov.in'] },
  { token: 'uidai', name: 'UIDAI (Aadhaar)', sites: ['uidai.gov.in'] },
  { token: 'aadhaar', name: 'Aadhaar (UIDAI)', sites: ['uidai.gov.in'] },
  { token: 'aadhar', name: 'Aadhaar (UIDAI)', sites: ['uidai.gov.in'] },
  { token: 'epfo', name: 'EPFO', sites: ['epfindia.gov.in'] },
  { token: 'parivahan', name: 'Parivahan (RTO)', sites: ['parivahan.gov.in'] },
  { token: 'echallan', name: 'e-Challan (Parivahan)', sites: ['parivahan.gov.in'] },
  { token: 'fastag', name: 'FASTag', sites: ['npci.org.in', 'ihmcl.co.in', 'fastag.ihmcl.com'] },
  { token: 'whatsapp', name: 'WhatsApp', sites: ['whatsapp.com', 'wa.me', 'whatsapp.net'] },
  { token: 'airtel', name: 'Airtel', sites: ['airtel.in', 'airtel.com'] },
  { token: 'jio', name: 'Jio', sites: ['jio.com', 'jiomart.com', 'jiocinema.com', 'jiohotstar.com'] },
  { token: 'netflix', name: 'Netflix', sites: ['netflix.com'] },
  { token: 'lic', name: 'LIC', sites: ['licindia.in', 'licindia.com'] },
];

/** Names only the government may use in a website's address. */
const GOVERNMENT_TOKENS = ['gov', 'govt', 'government', 'sarkar', 'sarkari', 'pmkisan', 'rto', 'police', 'cybercrime', 'customs', 'trai', 'rbi', 'sebi'];

/** Endings that only their owners can register, so a host under one is who it says. */
const RESTRICTED = [
  { suffix: 'gov.in', name: 'an Indian government website' },
  { suffix: 'nic.in', name: 'an Indian government website' },
  { suffix: 'bank.in', name: 'a bank registered with the RBI' },
  { suffix: 'fin.in', name: 'a financial company registered in India' },
  { suffix: 'ac.in', name: 'an Indian college or university' },
  { suffix: 'edu.in', name: 'an Indian school or college' },
  { suffix: 'mil.in', name: 'the Indian armed forces' },
];

/** Second-level endings, so `sbi.co.in` is the domain and not `co.in`. */
const SECOND_LEVEL = new Set([
  'co.in', 'net.in', 'org.in', 'gov.in', 'nic.in', 'ac.in', 'edu.in', 'res.in', 'firm.in', 'gen.in', 'ind.in', 'bank.in', 'fin.in', 'mil.in',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'com.br', 'co.za', 'com.sg', 'co.jp', 'com.pk', 'com.bd', 'com.np', 'com.cn', 'com.hk', 'com.my', 'co.id',
]);

/** Places anyone can put up a page in a minute. Each is treated as an ending, like co.in. */
export const FREE_HOSTS = [
  'github.io', 'web.app', 'firebaseapp.com', 'pages.dev', 'workers.dev', 'netlify.app', 'vercel.app', 'blogspot.com',
  'wixsite.com', 'weebly.com', '000webhostapp.com', 'glitch.me', 'ngrok-free.app', 'ngrok.io', 'ngrok.app', 'duckdns.org',
  'herokuapp.com', 'onrender.com', 'repl.co', 'replit.app', 'replit.dev', 'carrd.co', 'godaddysites.com', 'square.site', 'webflow.io',
  'framer.website', 'framer.app', 'azurewebsites.net', 'appspot.com', 'r2.dev', 'googleapis.com', 'googleusercontent.com',
  'blob.core.windows.net', 'web.core.windows.net', 'mystrikingly.com', 'jimdosite.com', 'webnode.page', 'site123.me', 'my.canva.site',
  'surge.sh', 'trycloudflare.com', 'loca.lt', 'serveo.net', 'myshopify.com', 'wordpress.com', 'business.site', 'notion.site',
  'typedream.app', 'tiiny.site', 'yolasite.com', 'ucoz.net', 'freehosting.com', 'infinityfreeapp.com', 'rf.gd', 'epizy.com', 'cloudns.ch',
  'dynv6.net', 'hopto.org', 'zapto.org', 'no-ip.org', 'ddns.net', 'sites.google.com',
];

/** Forms that collect anything, often used to harvest bank details. */
const FORM_HOSTS = ['docs.google.com/forms', 'forms.gle', 'forms.office.com', 'jotform.com', 'typeform.com'];

export const SHORTENERS = [
  'bit.ly', 'tinyurl.com', 't.ly', 'cutt.ly', 'is.gd', 'rb.gy', 'shorturl.at', 't.co', 'goo.gl', 'ow.ly', 'rebrand.ly', 'tiny.cc',
  's.id', 'v.gd', 'bitly.ws', 'shorte.st', 'adf.ly', 'qr.ae', 'lnkd.in', 'buff.ly', 'surl.li', 'tny.sh', 'urlz.fr', 'clck.ru', 'u.to',
  'shrtco.de', '1url.cz', 'bl.ink', 'short.gy', 'tr.im', 'x.gd', 'dub.sh', 'linktr.ee', 'shorturl.asia', 'n9.cl', 'bit.do', 'l.ead.me',
];

/** Endings that are cheap, rarely used by real businesses, and common in phishing reports. */
const RISKY_TLDS = new Set([
  'xyz', 'top', 'icu', 'cyou', 'sbs', 'click', 'buzz', 'rest', 'cfd', 'bond', 'vip', 'monster', 'quest', 'tk', 'ml', 'ga', 'cf', 'gq',
  'loan', 'win', 'bid', 'kim', 'work', 'support', 'help', 'live', 'online', 'site', 'website', 'store', 'shop', 'today', 'zip', 'mov',
  'country', 'stream', 'download', 'racing', 'review', 'party', 'date', 'faith', 'science', 'cam', 'gdn', 'mom', 'lat', 'autos', 'boats',
  'hair', 'beauty', 'skin', 'makeup', 'yachts', 'motorcycles', 'homes', 'pics', 'world', 'life', 'fun', 'space', 'pw', 'cc', 'su', 'ru',
]);

/** Words in a host that pretend to be a step in a bank's process. */
const BAIT_WORDS = ['kyc', 'verify', 'verification', 'update', 'secure', 'login', 'signin', 'account', 'reward', 'rewards', 'refund', 'claim', 'bonus', 'prize', 'support', 'helpdesk', 'customercare', 'care', 'unblock', 'reactivate', 'redeem', 'points', 'kyc-update', 'netbanking', 'pan', 'otp', 'wallet', 'gift', 'offer', 'free', 'lucky', 'payment', 'pay', 'billing', 'challan', 'parcel', 'delivery', 'track', 'tracking', 'redeliver'];

/** Top-level endings the extractor accepts on a bare domain (no https://), so "Rs.500" or "e.g." is never a link. */
const BARE_TLDS = new Set(['com', 'in', 'net', 'org', 'co', 'io', 'me', 'info', 'app', 'link', 'ly', 'gl', 'to', 'cc', 'us', 'uk', 'biz', 'site', 'online', ...RISKY_TLDS]);

// ---------------------------------------------------------------- words

const sayings = (strings) => strings.map((s) => new RegExp(s, 'iu'));

/**
 * What scam messages ask for. `weight` is how much it counts: 3 or more is a
 * scam on its own, 1–2 is a warning. Hindi and Hinglish are matched alongside
 * English because that is how these messages arrive.
 */
export const MESSAGE_SIGNS = [
  {
    id: 'secret', weight: 4,
    text: 'it asks for an OTP, PIN, CVV or password. no bank, company, courier or officer ever asks for these. anyone who does is stealing.',
    any: sayings([
      String.raw`\b(share|tell|send|give|provide|enter|forward|read out|bata\w*|bhej\w*|de do|dijiye)\b.{0,50}\b(otp|o\.t\.p|one[- ]time password|upi pin|m-?pin|atm pin|pin|cvv|password|passcode)\b`,
      String.raw`\b(otp|upi pin|m-?pin|atm pin|cvv|password)\b.{0,50}\b(share|tell|send|give|provide|enter|forward|bata\w*|bhej\w*|de do|dijiye)\b`,
      String.raw`(ओटीपी|पिन|पासवर्ड).{0,40}(बताएं|बताइए|बताओ|भेजें|भेजो|शेयर|दें)`,
    ]),
  },
  {
    id: 'arrest', weight: 5,
    text: 'it talks of police, CBI, customs, TRAI or a court and a case against you. officers never arrest anyone over a phone or video call, never keep you on a call, and never ask for money to close a case. "digital arrest" is always a scam.',
    any: sayings([
      String.raw`digital arrest`,
      String.raw`\b(cbi|ncb|narcotics|enforcement directorate|crime branch|cyber ?cell|mumbai police|delhi police|customs (officer|department)|trai|supreme court|rbi officer|police (officer|station))\b.{0,160}\b(arrest|case|warrant|fir|illegal|drugs|money laundering|parcel|aadhaar|disconnect|blocked|suspend)\w*`,
      String.raw`\b(arrest warrant|money laundering|drugs? (found|in (your|the) parcel)|your (number|sim|aadhaar) (is|was|has been) (used|linked|involved))\b`,
      String.raw`(गिरफ्तार|डिजिटल अरेस्ट|मनी लॉन्ड्रिंग)`,
    ]),
  },
  {
    id: 'remote', weight: 4,
    text: 'it asks you to install a screen-sharing or support app. that lets a stranger see and work your phone, including your bank app.',
    any: sayings([String.raw`\b(anydesk|any desk|teamviewer|quicksupport|quick support|rustdesk|airdroid|alpemix|screen ?shar\w*|remote access|ultraviewer)\b`]),
  },
  {
    id: 'electricity', weight: 4,
    text: 'it says your electricity will be cut tonight unless you call or pay. power companies send bills, not threats from a mobile number.',
    any: sayings([
      String.raw`\b(electricity|electric|bijli|power|light|bescom|bses|msedcl|mseb|tneb|tata power|adani)\b.{0,80}\b(disconnect\w*|cut|kat\w*|band)\b`,
      String.raw`\b(previous|last) month'?s? bill (was )?not (been )?update`,
      String.raw`(बिजली).{0,60}(कट|काट|बंद)`,
    ]),
  },
  {
    id: 'kyc', weight: 3,
    text: 'it says your KYC, PAN or Aadhaar needs updating through a link or a call. banks do that in their own app or at the branch, never through a link in a message.',
    any: sayings([
      String.raw`\b(kyc|e-?kyc|pan( card)?|aadhaa?r)\b.{0,60}\b(update\w*|expir\w*|block\w*|suspend\w*|verif\w*|link\w*|pending|incomplete|band)\b`,
      String.raw`\b(update|complete|verify|re-?verify|link)\w*\s+(your\s+)?(e-?kyc|kyc|pan( card)?|aadhaa?r)\b`,
      String.raw`(केवाईसी|पैन|आधार).{0,40}(अपडेट|बंद|ब्लॉक|लिंक)`,
    ]),
  },
  {
    id: 'blocked', weight: 2,
    text: 'it says an account, card, SIM or wallet will be blocked. scams start with a fright so you act before you think.',
    any: sayings([
      String.raw`\b(account|a\/c|card|sim|number|wallet|yono|net ?banking|connection|upi id|bank)\b.{0,50}\b(block\w*|suspend\w*|deactivat\w*|freez\w*|frozen|band ho|closed|disabled|on hold)\b`,
      String.raw`(खाता|अकाउंट|सिम|कार्ड).{0,40}(बंद|ब्लॉक)`,
    ]),
  },
  {
    id: 'parcel', weight: 2,
    text: 'it says a parcel is stuck and needs your address, a small fee or a call. couriers do not hold parcels for a fee paid through a link.',
    any: sayings([String.raw`\b(parcel|package|courier|shipment|consignment|india ?post|speed post|fedex|dhl|blue ?dart|delhivery)\b.{0,100}\b(held|hold|customs|incomplete address|undeliver\w*|failed|pending|redeliver\w*|re-deliver\w*|seized|illegal|returned)\b`]),
  },
  {
    id: 'prize', weight: 3,
    text: 'it says you have won something. you cannot win a draw you never entered, and real prizes never cost a "fee" to claim.',
    any: sayings([
      String.raw`\b(won|winner|lottery|lucky draw|lucky winner|prize|jackpot|kbc|kaun banega|congratulations|congrats|badhai)\b.{0,100}(rs\.?|₹|inr|lakh|lac|crore|car|iphone|reward|claim|cash)`,
      String.raw`(लॉटरी|इनाम|जीत|बधाई).{0,60}(रुपये|₹|लाख|करोड़)`,
    ]),
  },
  {
    id: 'job', weight: 3,
    text: 'it offers easy money for small online tasks (liking videos, rating hotels, "tasks" on Telegram). these pay a little at first, then ask you to "invest" to unlock more, and keep it.',
    any: sayings([
      String.raw`\b(part[- ]?time|work from home|wfh|home based|daily (income|earning|payment)|earn (rs\.?|₹)?\s?\d|like (youtube )?videos|subscribe (to )?channels|rate (hotels|products|movies)|prepaid task|telegram task|simple task)\b.{0,120}(earn\w*|salary|income|payment|paid|commission|₹|rs\.?|per day|daily)`,
      String.raw`\b(earn|kamaye|kamao)\b.{0,30}(rs\.?|₹)\s?\d[\d,]*.{0,30}\b(daily|per day|roz|a day|from home)`,
    ]),
  },
  {
    id: 'investment', weight: 3,
    text: 'it promises guaranteed or very high returns. no real investment can promise that; these are taken away when you try to withdraw.',
    any: sayings([
      String.raw`\b(guaranteed|assured|fixed|double|triple)\b.{0,40}\b(returns?|profits?|income|money|paisa)\b`,
      String.raw`\b\d{2,3}\s?%\s?(returns?|profits?)\b.{0,30}\b(daily|weekly|monthly|per day|per month|in \d+ days)`,
      String.raw`\b(stock|trading|ipo|crypto|forex)\b.{0,60}\b(vip group|tips group|insider|guaranteed|sure shot)\b`,
    ]),
  },
  {
    id: 'collect', weight: 3,
    text: 'it asks you to scan a code or enter your PIN to receive money. you never need your PIN, or to scan anything, to get money. those only ever send it.',
    any: sayings([
      String.raw`\b(scan|qr)\b.{0,60}\b(receive|get|credit\w*|milega|aayega|refund)\b`,
      String.raw`\b(receive|get|credit)\b.{0,40}\b(money|amount|payment|refund|rs\.?|₹).{0,40}\b(pin|scan|qr|approve|accept (the )?request)\b`,
    ]),
  },
  {
    id: 'mistake', weight: 2,
    text: 'someone says they sent money "by mistake" and wants it back. check your bank app, not the message: the "payment" is usually a fake SMS or a request to pay them.',
    any: sayings([String.raw`\b(sent|transferred|paid|bhej diya|bheja)\b.{0,50}\b(by mistake|mistakenly|galti se|wrongly|wrong number|accidentally)\b`]),
  },
  {
    id: 'refund', weight: 2,
    text: 'it offers a refund, cashback or reward points that need a link to claim. real refunds arrive by themselves.',
    any: sayings([String.raw`\b(refund|cash ?back|tax refund|it refund|reward points|credit card points|redeem points|bonus)\b.{0,80}\b(claim|click|link|credited|redeem|approved|expire|expiring|today)\b`]),
  },
  {
    id: 'challan', weight: 2,
    text: 'it says you have a traffic fine to pay through a link. check challans only on parivahan.gov.in or the mParivahan app.',
    any: sayings([String.raw`\b(e-?challan|challan|traffic (fine|violation)|rto (fine|notice)|fastag)\b`]),
  },
  {
    id: 'family', weight: 3,
    text: 'someone with a new number says they are family and needs money. call them on the number you already have before you pay anything.',
    any: sayings([String.raw`\b(hi|hello|hey)?\s?(mum|mom|mummy|dad|papa|beta|bhai|didi)?.{0,20}\b(new number|naya number|my number changed|lost my phone|phone (is )?broken)\b.{0,160}\b(money|pay|send|transfer|paise|urgent|help|upi)\b`]),
  },
  {
    id: 'fee', weight: 2,
    text: 'it asks for a small fee first (processing, registration, customs, GST). that fee is the scam; whatever it unlocks never comes.',
    any: sayings([String.raw`\b(processing|registration|clearance|customs|gst|tax|delivery|verification|security|refundable|token)\s+(fee|charge|amount|deposit)s?\b`]),
  },
  {
    id: 'telegram', weight: 1,
    text: 'it moves the conversation to Telegram, where the people behind it are hard to trace or report.',
    any: sayings([String.raw`\b(telegram|t\.me\/)`]),
  },
  {
    id: 'urgent', weight: 1,
    text: 'it hurries you ("today", "within 24 hours", "last warning"). hurry is how scams stop you checking.',
    any: sayings([
      String.raw`\b(urgent\w*|immediately|right now|tonight|by today|within (2|12|24|48) ?(hours|hrs|hr|minutes)|last (date|chance|warning|reminder)|final (notice|warning)|turant|aaj hi|abhi)\b`,
      String.raw`(तुरंत|आज ही|अभी)`,
    ]),
  },
  {
    id: 'call', weight: 1,
    text: 'it wants you to call a mobile number. a bank\'s real helpline is printed on your card and in its app; call that instead.',
    any: sayings([String.raw`\b(call|contact|whatsapp|dial|sampark)\b.{0,30}(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}`]),
  },
];

/** The bank's own warning, which mentions OTPs and PINs in order to say never to share them. */
const WARNINGS = /\b(do not|don'?t|dont|never|not to|mat|na)\s+(share|disclose|tell|give|send|bata\w*|bhej\w*)\b[^.!\n]*|(किसी (के )?साथ|किसी को)[^.!\n]*(न|मत)[^.!\n]*/giu;

// ---------------------------------------------------------------- extraction

const URL_WITH_SCHEME = /\bhttps?:\/\/[^\s<>"'`]+/giu;
const BARE_DOMAIN = /(?<![@\w.\/-])(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24})(?::\d{2,5})?(?:\/[^\s<>"'`]*)?/giu;
const TRAILING = /[.,;:!?)\]}'"»”’]+$/u;
const UPI = /(?<![\w.@-])([a-z0-9][\w.-]{1,255})@([a-z][a-z0-9]{1,30})(?![\w.@-]*\.[a-z])/giu;
const PHONE = /(?<![\d+])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)|(?<![\d+])1800[\s-]?\d{3}[\s-]?\d{4}(?!\d)|\+(?!91)\d{1,3}[\s-]?\d[\d\s-]{6,13}\d/gu;

function tidyUrl(raw) {
  let text = raw.replace(TRAILING, '');
  // A closing bracket that opened inside the link is part of it (wikipedia-style).
  if ((raw.match(/\(/g) || []).length > (text.match(/\)/g) || []).length && raw.endsWith(')')) text = raw;
  return text;
}

/** Links, phone numbers and UPI IDs, in the order they appear. */
export function extract(text) {
  const source = String(text || '').slice(0, MAX_TEXT);
  const links = [];
  const seen = new Set();
  const add = (raw) => {
    const value = tidyUrl(raw);
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
      if (!url.hostname.includes('.')) return;
      const key = url.href;
      if (seen.has(key)) return;
      seen.add(key);
      links.push({ given: value, url: url.href });
    } catch { /* not a link after all */ }
  };
  const withScheme = source.match(URL_WITH_SCHEME) || [];
  withScheme.forEach(add);
  const rest = source.replace(URL_WITH_SCHEME, ' ');
  for (const match of rest.matchAll(BARE_DOMAIN)) {
    if (BARE_TLDS.has(match[1].toLowerCase()) || /\//.test(match[0]) || /^www\./i.test(match[0])) add(match[0]);
  }

  const upis = [];
  for (const match of rest.matchAll(UPI)) {
    const id = `${match[1]}@${match[2]}`.toLowerCase();
    if (!upis.includes(id)) upis.push(id);
  }

  const phones = [];
  for (const match of source.replace(URL_WITH_SCHEME, ' ').matchAll(PHONE)) {
    const digits = match[0].replace(/[^\d+]/g, '');
    if (!phones.includes(digits)) phones.push(digits);
  }
  return { links: links.slice(0, MAX_LINKS), moreLinks: Math.max(0, links.length - MAX_LINKS), phones, upis };
}

// ---------------------------------------------------------------- reading a host

const hasSuffix = (host, suffix) => host === suffix || host.endsWith(`.${suffix}`);

/** The part of a host someone registered: `kyc.sbi-update.xyz` → `sbi-update.xyz`. */
export function registrable(host) {
  const clean = String(host || '').toLowerCase().replace(/\.$/, '');
  const free = FREE_HOSTS.find((suffix) => !suffix.includes('/') && clean.endsWith(`.${suffix}`));
  const parts = clean.split('.');
  if (free) return parts.slice(-(free.split('.').length + 1)).join('.');
  if (parts.length > 2 && SECOND_LEVEL.has(parts.slice(-2).join('.'))) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

/**
 * Folds letters and digits that pass for each other at a glance onto one
 * spelling, so `sb1`, `sbl` and `sbi` read the same. Applied to both sides of
 * a comparison.
 */
export function unconfuse(text) {
  return String(text).toLowerCase()
    .replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd')
    .replace(/[1l|!]/g, 'i').replace(/0/g, 'o').replace(/3/g, 'e').replace(/[5$]/g, 's').replace(/4/g, 'a').replace(/7/g, 't').replace(/8/g, 'b');
}

const isIp = (host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');

export function officialFor(host) {
  const clean = host.toLowerCase();
  const restricted = RESTRICTED.find((entry) => hasSuffix(clean, entry.suffix));
  if (restricted) return { name: restricted.name, restricted: true };
  const brand = BRANDS.find((entry) => entry.sites.some((site) => hasSuffix(clean, site)));
  return brand ? { name: `${brand.name}'s real website`, brand: brand.name } : null;
}

function tokens(host) {
  return host.toLowerCase().split(/[.\-_]+/).filter(Boolean);
}

/** What a short brand name may be glued to in a scam host: "onlinesbi", "sbikyc", "hdfc24". */
const GLUE_BEFORE = ['online', 'my', 'yono', 'net', 'e', 'm', 'i', 'www', 'secure', 'update', 'verify', 'kyc', 'mobile', 'app', 'new', 'get', 'official'];

function wears(part, token) {
  const p = unconfuse(part);
  const t = unconfuse(token);
  if (p === t) return true;
  if (p.length <= t.length) return false;
  if (t.length >= 5) return p.includes(t);
  if (t.length === 4 && p.startsWith(t)) return true;
  const after = p.startsWith(t) ? p.slice(t.length) : null;
  const before = p.endsWith(t) ? p.slice(0, -t.length) : null;
  return (after !== null && (/^\d+$/.test(after) || BAIT_WORDS.some((w) => after === unconfuse(w))))
    || (before !== null && GLUE_BEFORE.some((w) => before === unconfuse(w)));
}

/** Brands a host borrows without being theirs. */
export function borrowedNames(host) {
  if (officialFor(host)) return [];
  const parts = tokens(host);
  const squashed = unconfuse(host.replace(/[.\-_]/g, ''));
  const found = [];
  for (const brand of BRANDS) {
    const hit = brand.token.length >= 5 ? squashed.includes(unconfuse(brand.token)) : parts.some((part) => wears(part, brand.token));
    if (hit && !found.some((f) => f.name === brand.name)) found.push({ name: brand.name, sites: brand.sites });
  }
  return found;
}

function claimsGovernment(host) {
  if (RESTRICTED.some((entry) => hasSuffix(host, entry.suffix))) return false;
  return tokens(host).some((part) => GOVERNMENT_TOKENS.includes(part) || GOVERNMENT_TOKENS.some((t) => t.length >= 4 && part.startsWith(t) && part.length > t.length + 2));
}

const sign = (weight, text, about) => ({ weight, text, ...(about ? { about } : {}) });

/** What the address alone gives away, before anything is fetched. */
export function readAddress(href) {
  const url = new URL(href);
  const host = url.hostname.toLowerCase();
  const signs = [];
  const at = href.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  if (at.includes('@')) signs.push(sign(4, 'the link hides its real address after an "@". everything before the @ is decoration.'));
  if (isIp(host)) signs.push(sign(3, 'the link is a bare number, not a website name. real companies never send these.'));
  if (host.includes('xn--')) signs.push(sign(3, 'the address uses letters from another alphabet that look like english ones, to pass for a site it isn\'t.'));
  const official = officialFor(host);
  if (official) {
    signs.push(sign(official.restricted ? -3 : -2, `this is ${official.name}.`));
    return { host, domain: registrable(host), official: official.name, signs };
  }
  const borrowed = borrowedNames(host);
  for (const brand of borrowed) {
    signs.push(sign(4, `the address uses ${brand.name}'s name, but isn't ${brand.name}'s website. theirs is ${brand.sites.filter((s) => s.includes('.')).slice(0, 2).join(' or ')}.`));
  }
  if (!borrowed.length && claimsGovernment(host)) {
    signs.push(sign(4, 'the address sounds official, but government websites in india end in .gov.in or .nic.in, and this doesn\'t.'));
  }
  if (SHORTENERS.some((s) => hasSuffix(host, s))) signs.push(sign(0, 'a short link, which hides where it goes. it was followed to see.'));
  const free = FREE_HOSTS.find((s) => !s.includes('/') && hasSuffix(host, s)) || (host === 'sites.google.com' && 'sites.google.com');
  if (free) signs.push(sign(2, `the page is on ${free}, where anyone can make a website for free in a minute. banks and companies don't use these.`));
  if (FORM_HOSTS.some((f) => `${host}${url.pathname}`.startsWith(f) || host === f)) {
    signs.push(sign(2, 'it is a form anyone can make. never put bank details, card numbers or ID numbers into one sent in a message.'));
  }
  const tld = host.split('.').pop();
  if (RISKY_TLDS.has(tld)) signs.push(sign(2, `the address ends in .${tld}, which is cheap and common in scams. real indian businesses mostly use .in or .com.`));
  const bait = tokens(registrable(host)).filter((t) => BAIT_WORDS.includes(t));
  if (bait.length && !free) signs.push(sign(1, `the name of the site has "${bait[0]}" in it, a word scam sites use to look like a step in a real process.`));
  if ((registrable(host).match(/-/g) || []).length >= 2) signs.push(sign(1, 'the address strings words together with dashes, the way throwaway scam sites do.'));
  if (/\.apk(\?|#|$)/i.test(url.pathname)) signs.push(sign(5, 'it downloads an app (.apk) from outside the play store. installing it lets them read your SMS, including bank OTPs.'));
  if (url.protocol === 'http:' && !isIp(host)) signs.push(sign(0, 'the link isn\'t secure (http, not https).'));
  return { host, domain: registrable(host), signs };
}

// ---------------------------------------------------------------- the network

async function timed(fetcher, url, init = {}, ms = 6000) {
  return fetcher(url, { ...init, signal: AbortSignal.timeout(ms) });
}

async function readSome(response, limit = PAGE_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, limit));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.max(0, all.length - offset));
    all.set(part, offset);
    offset += part.length;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

/** Where a page sends you without a click: a meta refresh or a plain location change. */
export function scriptedRedirect(html, base) {
  const meta = /<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["']?\s*\d+\s*;\s*url=([^"'>\s]+)/i.exec(html)
    || /<meta[^>]+content=["']?\s*\d+\s*;\s*url=([^"'>\s]+)[^>]*http-equiv=["']?refresh/i.exec(html);
  const script = /(?:window\.|document\.|top\.|self\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']\s*\)/i.exec(html);
  const target = meta?.[1] || script?.[1] || script?.[2];
  if (!target) return '';
  try {
    const next = new URL(target.replace(/&amp;/g, '&'), base);
    return /^https?:$/.test(next.protocol) ? next.href : '';
  } catch { return ''; }
}

/** What the landing page asks for, and whose clothes it wears. */
export function readPage(html, host) {
  const signs = [];
  const title = (/<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html)?.[1] || '')
    .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const lower = html.toLowerCase();
  const asks = [];
  if (/<input[^>]+type=["']?password/i.test(html)) asks.push('a password');
  if (/(name|id|placeholder)=["'][^"']*(otp|one.?time)/i.test(html)) asks.push('an OTP');
  if (/(name|id|placeholder)=["'][^"']*(cvv|card.?number|cardno|expiry)/i.test(html)) asks.push('card details');
  if (/(name|id|placeholder)=["'][^"']*(mpin|upi.?pin|atm.?pin)/i.test(html)) asks.push('a PIN');
  if (/(name|id|placeholder)=["'][^"']*(aadh?aa?r|pan.?(no|number|card))/i.test(html)) asks.push('ID numbers');
  if (!officialFor(host)) {
    const named = BRANDS.filter((brand) => brand.token.length >= 4 && new RegExp(`\\b${brand.token}\\b`, 'i').test(`${title} ${lower.slice(0, 20000)}`))
      .map((brand) => brand.name).filter((name, i, all) => all.indexOf(name) === i);
    if (named.length && (asks.length || title)) {
      if (named.some((name) => new RegExp(name.split(' ')[0], 'i').test(title))) {
        signs.push(sign(3, `the page calls itself ${named[0]}${title ? ` ("${title.slice(0, 60)}")` : ''}, but isn't on ${named[0]}'s website.`));
      }
    }
    if (asks.length) {
      signs.push(sign(asks.some((a) => a !== 'a password') ? 3 : 1, `the page asks for ${asks.join(', ')}.`));
    }
  }
  return { title, asks, signs };
}

const DEFAULT_FEED = 'https://openphish.com/feed.txt';

/** The OpenPhish community list, fetched at most hourly and kept for the life of the worker. */
export function createFeed({ fetch: fetcher, now = () => Date.now(), url = DEFAULT_FEED }) {
  let list = null;
  let fetchedAt = 0;
  return async function feed() {
    if (list && now() - fetchedAt < 60 * 60 * 1000) return list;
    try {
      const response = await timed(fetcher, url, { cf: { cacheTtl: 3600, cacheEverything: true } }, 5000);
      if (!response.ok) throw new Error(String(response.status));
      const text = await response.text();
      const urls = new Set();
      const hosts = new Set();
      for (const line of text.split('\n')) {
        const value = line.trim();
        if (!value) continue;
        urls.add(value.replace(/\/$/, ''));
        try {
          const host = new URL(value).hostname.toLowerCase();
          const shared = SHORTENERS.some((s) => hasSuffix(host, s)) || ['docs.google.com', 'sites.google.com', 'forms.gle'].includes(host)
            || FREE_HOSTS.some((s) => host === s);
          if (!shared) hosts.add(host);
        } catch { /* skip */ }
      }
      list = { urls, hosts };
      fetchedAt = now();
    } catch {
      if (!list) return null;
    }
    return list;
  };
}

function onFeed(list, href) {
  if (!list) return false;
  const host = new URL(href).hostname.toLowerCase();
  return list.urls.has(href.replace(/\/$/, '')) || list.hosts.has(host);
}

/** How long ago the domain was registered, from RDAP (the modern whois). */
export async function domainAge(fetcher, domain, now = Date.now()) {
  try {
    const response = await timed(fetcher, `https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { accept: 'application/rdap+json, application/json' } }, 5000);
    if (!response.ok) return null;
    const data = await response.json();
    const event = (data.events || []).find((e) => /registration/i.test(e.eventAction || ''));
    const when = Date.parse(event?.eventDate || '');
    if (!Number.isFinite(when)) return null;
    return { registered: new Date(when).toISOString().slice(0, 10), days: Math.floor((now - when) / DAY) };
  } catch {
    return null;
  }
}

export function ageSign(age) {
  if (!age) return null;
  if (age.days < 0) return null;
  if (age.days <= 30) return sign(4, `the website was made ${age.days <= 1 ? 'in the last day' : `${age.days} days ago`}. scam sites are new; they are thrown away within weeks.`);
  if (age.days <= 180) return sign(2, `the website is only ${Math.round(age.days / 30)} months old (registered ${age.registered}).`);
  if (age.days >= 5 * 365) return sign(-1, `the website has been around since ${age.registered.slice(0, 4)}.`);
  return null;
}

/** Follows a link the way a phone would, hop by hop, and reads where it lands. */
export async function follow(fetcher, start) {
  const chain = [start];
  let current = start;
  let html = '';
  let status = 0;
  let error = '';
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const host = new URL(current).hostname;
    if (isIp(host)) { error = 'a bare number; not opened'; break; }
    let response;
    try {
      response = await timed(fetcher, current, {
        redirect: 'manual',
        headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-language': 'en-IN,en;q=0.9,hi;q=0.8' },
      });
    } catch (e) {
      error = /timeout|abort/i.test(String(e?.name || e)) ? 'it took too long to answer' : 'it didn\'t answer';
      break;
    }
    status = response.status;
    const location = response.headers.get('location');
    if (status >= 300 && status < 400 && location) {
      response.body?.cancel?.().catch?.(() => {});
      let next;
      try { next = new URL(location, current).href; } catch { break; }
      if (!/^https?:/.test(next) || chain.includes(next)) break;
      chain.push(next);
      current = next;
      continue;
    }
    const type = response.headers.get('content-type') || '';
    if (/html|text\/plain/i.test(type) || !type) {
      html = await readSome(response);
      const scripted = scriptedRedirect(html, current);
      if (scripted && !chain.includes(scripted) && hop < MAX_HOPS) {
        chain.push(scripted);
        current = scripted;
        html = '';
        continue;
      }
    } else {
      response.body?.cancel?.().catch?.(() => {});
      if (/android\.package-archive/i.test(type)) html = '\u0000apk';
    }
    break;
  }
  return { chain, final: current, status, html, error };
}

// ---------------------------------------------------------------- the whole check

export function verdictFor(score, strongest) {
  if (score >= 4 || strongest >= 4) return 'scam';
  if (score >= 2 || strongest >= 2) return 'careful';
  return 'clear';
}

const ADVICE = [
  'never share an OTP, PIN or CVV, with anyone, for any reason.',
  'lost money? call 1930 straight away (the national cyber crime helpline) and report it on cybercrime.gov.in. the first hours matter.',
  'report the message or number on sancharsaathi.gov.in (chakshu), so it can be shut down for everyone.',
];

/**
 * Reads a message and every link in it. `net` carries `fetch` and `feed`; with
 * neither, only the words and addresses are read (that is what the tests use).
 */
export async function check(text, net = {}) {
  const message = String(text || '').trim().slice(0, MAX_TEXT);
  const found = extract(message);
  const signs = [];
  const now = net.now ? net.now() : Date.now();

  // "do not share this OTP with anyone" is the bank talking, not a scam: drop the warnings before reading.
  const read = message.replace(WARNINGS, ' ');
  for (const rule of MESSAGE_SIGNS) {
    if (rule.any.some((re) => re.test(read))) signs.push({ ...sign(rule.weight, rule.text), id: rule.id });
  }

  const list = net.feed ? await net.feed() : null;
  const links = await Promise.all(found.links.map(async (link) => {
    const report = { given: link.given, url: link.url, chain: [link.url], final: link.url, signs: [] };
    const start = readAddress(link.url);
    report.signs.push(...start.signs);
    if (net.fetch) {
      const trip = await follow(net.fetch, link.url);
      report.chain = trip.chain;
      report.final = trip.final;
      if (trip.error) report.note = trip.error;
      if (trip.final !== link.url) {
        const end = readAddress(trip.final);
        report.signs = report.signs.filter((s) => s.weight > 0 || !start.official || end.official);
        for (const s of end.signs) if (!report.signs.some((t) => t.text === s.text)) report.signs.push(s);
        if (start.official && !end.official && !SHORTENERS.some((sh) => hasSuffix(new URL(trip.final).hostname, sh))) {
          report.signs = report.signs.filter((s) => s.weight > 0);
          report.signs.push(sign(2, `it starts on ${start.host} but sends you on to ${end.host}.`));
        }
      }
      if (trip.html === '\u0000apk') report.signs.push(sign(5, 'it downloads an app from outside the play store. don\'t install it: it can read your SMS, including bank OTPs.'));
      else if (trip.html) {
        const page = readPage(trip.html, new URL(trip.final).hostname);
        if (page.title) report.title = page.title;
        report.signs.push(...page.signs);
      }
      const finalHost = new URL(trip.final).hostname.toLowerCase();
      const domain = registrable(finalHost);
      const shared = FREE_HOSTS.some((s) => hasSuffix(finalHost, s)) || isIp(finalHost);
      if (!shared && !officialFor(finalHost)) {
        const age = await domainAge(net.fetch, domain, now);
        if (age) report.age = age;
        const aged = ageSign(age);
        if (aged) report.signs.push(aged);
      }
      if (list && trip.chain.some((href) => onFeed(list, href))) {
        report.signs.push(sign(6, 'it is on a public list of known phishing pages (openphish).'));
      }
    }
    if (net.safeBrowsing) {
      const hits = await net.safeBrowsing(report.chain).catch(() => []);
      if (hits.length) report.signs.push(sign(6, 'google safe browsing lists it as dangerous.'));
    }
    report.host = new URL(report.final).hostname;
    return report;
  }));

  for (const phone of found.phones) {
    if (/^\+(?!91)/.test(phone)) {
      signs.push(sign(1, `it gives a foreign number (${phone}). job and investment scams often come from abroad.`));
    }
  }
  if (found.upis.length && signs.some((s) => ['collect', 'mistake', 'prize', 'job', 'refund', 'parcel', 'electricity', 'fee', 'investment'].includes(s.id))) {
    signs.push(sign(1, `it gives a UPI ID to pay (${found.upis[0]}). once paid, it is very hard to get back.`));
  }
  if (found.links.length && signs.some((s) => ['kyc', 'blocked', 'refund', 'parcel', 'challan', 'prize'].includes(s.id))
    && !links.every((l) => l.signs.some((s) => s.weight < 0))) {
    signs.push(sign(2, 'it wants you to fix something through a link. open your bank\'s or the company\'s own app instead, and look there.'));
  }

  const everySign = [...signs, ...links.flatMap((l) => l.signs)];
  const score = everySign.reduce((sum, s) => sum + s.weight, 0);
  const strongest = everySign.reduce((most, s) => Math.max(most, s.weight), 0);
  let verdict = verdictFor(score, strongest);
  if (!message) verdict = 'empty';

  return {
    status: 'checked',
    verdict,
    score,
    signs: signs.sort((a, b) => b.weight - a.weight).map(({ id, ...rest }) => rest),
    links: links.map((l) => ({ ...l, signs: l.signs.sort((a, b) => b.weight - a.weight) })),
    moreLinks: found.moreLinks,
    phones: found.phones,
    upis: found.upis,
    advice: ADVICE,
  };
}

// ---------------------------------------------------------------- http

function json(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}),
    },
  });
}

/**
 * The HTTP face: POST /api/scam with {"text": "..."}. `limit(ip)` resolves
 * true while the address is under its allowance; `origins` are the pages
 * allowed to ask from a browser (the tools site itself needs none: it is the
 * same origin).
 */
export function createScamCheck({ fetch: fetcher, feed, safeBrowsing, limit = async () => true, origins = [] }) {
  return {
    async handle(request, { ip = '' } = {}) {
      const url = new URL(request.url);
      const origin = request.headers.get('origin') || '';
      const allowed = origins.includes(origin) ? origin : '';
      if (request.method === 'OPTIONS' && allowed) {
        return new Response(null, { status: 204, headers: { 'access-control-allow-origin': allowed, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
      }
      if (url.pathname !== '/api/scam') return json(404, { status: 'error', message: 'no such thing.' });
      if (request.method !== 'POST') return json(405, { status: 'error', message: 'no.' });
      if (origin && origin !== url.origin && !allowed) return json(403, { status: 'error', message: 'not from here.' });
      if (!(await limit(ip))) return json(429, { status: 'error', message: 'that\'s a lot of checks. wait a minute and try again.' }, allowed);
      let body;
      try {
        const raw = await request.text();
        if (raw.length > MAX_TEXT * 4) return json(413, { status: 'error', message: 'that\'s too long. paste just the message.' }, allowed);
        body = JSON.parse(raw || '{}');
      } catch {
        return json(400, { status: 'error', message: 'that didn\'t come through. try again.' }, allowed);
      }
      const text = String(body.text || '').trim();
      if (!text) return json(400, { status: 'error', message: 'paste the message or link first.' }, allowed);
      try {
        return json(200, await check(text, { fetch: fetcher, feed, safeBrowsing }), allowed);
      } catch (error) {
        console.error('scam check:', error);
        return json(500, { status: 'error', message: 'something broke. try again in a bit.' }, allowed);
      }
    },
  };
}
