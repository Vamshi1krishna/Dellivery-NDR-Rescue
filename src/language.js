import { istDate, validSlotDate } from './tms.js';

export function normalize(text) {
  return String(text).slice(0,4000).normalize('NFKC').replace(/\s+/gu,' ').replace(/[‘’]/g,"'").replace(/[०-९]/g,c=>String(c.charCodeAt(0)-0x966))
    .replace(/[௦-௯]/g,c=>String(c.charCodeAt(0)-0xbe6)).trim();
}
// Correct a small set of common command typos without rewriting address fields.
function intentText(text) {
  return normalize(text).toLowerCase()
    .replace(/\b(?:tomorow|tommorow|tommorrow|tmrw)\b/g,'tomorrow')
    .replace(/\b(?:mornng|moring|mornin)\b/g,'morning')
    .replace(/\b(?:aftrnoon|afternon)\b/g,'afternoon')
    .replace(/\b(?:evning|eveing)\b/g,'evening')
    .replace(/\beve\b/g,'evening')
    .replace(/\b(?:pincod|pinocde)\b/g,'pincode')
    .replace(/\b(?:subah)\b/g,'subah');
}
export function detectLanguage(text, current='en') {
  if (/[\u0b80-\u0bff]/u.test(text)) return 'ta';
  if (/[\u0900-\u097f]/u.test(text)) return 'hi';
  if (/\b(haan|han|nahi|nahin|kal|parso|subah|dopahar|shaam|sham|karo|karna|bhej|bhejdo|bhejna|band karo|paas|galat|chahiye|mujhe|theek|maine|ghar|tha|lunga|toh|bhaiya|wala|paisa)\b/i.test(text)) return 'hinglish';
  // Keep short acknowledgements in the current language, while allowing a
  // customer to switch languages in a substantive message.
  if (/\b(tomorrow|today|morning|afternoon|evening|please|delivery|deliver|address|landmark|pincode|payment|cancel|ordered|return|online|refused)\b/i.test(text) &&
      /\b(i|my|the|it|is|can|please|want|works|at|for|to|again|instead)\b/i.test(text)) return 'en';
  return current;
}
export function languageFromPreference(p) {
  return ['en','hi','hinglish','ta'].includes(p) ? p : 'en';
}
export function signals(input, now=Date.now()) {
  const t=intentText(input);
  const command=t.replace(/^[\s,;:!?.।…]+|[\s,;:!?.।…]+$/gu,'');
  const day=extractDay(t,now);
  const slot=extractSlot(t);
  const stop = !/\b(?:don't|do not|never)\s+stop\b/iu.test(t) && (/^(?:(?:please\s+)?stop(?:\s+(?:please|now))?|unsubscribe(?:\s+me)?(?:\s+please)?|opt me out|(?:please\s+)?band karo|(?:कृपया\s+)?बंद (?:करो|करें|कीजिए)|நிறுத்து|நிறுத்துங்கள்)$/iu.test(command) ||
    /^(?:please\s+)?stop[,!.]\s*/i.test(t) ||
    /\b(?:no more messages(?: please)?|stop (?:messaging|contacting|texting)(?: me)?|stop sending (?:me )?(?:messages|texts)|(?:don't|do not) send me (?:any )?(?:messages|texts)|(?:don't|do not) (?:message|text|contact) me|do not disturb me again|remove me from (?:the )?list|stop bhejna|(?:messages?|sms|text|msg) (?:karna )?band (?:karo|karein|kijiye)|(?:message|msg|sms) mat (?:bhej(?:o|na|iye)|karo|karein|kijiye))\b/iu.test(t) ||
    (!day && !slot && /\b(?:stop calling me|(?:don't|do not) call me)\b/iu.test(t)) ||
    /(?:मुझे|अब|और|फिर)?\s*(?:मैसेज|मेसेज|संदेश) (?:मत (?:भेजो|भेजें|भेजना|करो|करें)|न भेजें|भेजना बंद (?:करो|करें|कीजिए)|बंद (?:करो|करें|कीजिए))|(?:செய்தி|மெசேஜ்|மெஸேஜ்) (?:அனுப்ப வேண்டாம்|அனுப்பாதீர்கள்|அனுப்பாதீங்க)|(?:செய்தி அனுப்புவதை|மெசேஜ் அனுப்புவதை) நிறுத்த/iu.test(t));
  const abuse = /\b(idiots?|stupid|useless|worst company|go to hell|pagal|bekaar|dimaag mat khao|fuck(?:ing|ed|ers?|s)?|shit(?:ty)?|bastards?)\b|बेकार|बेवकूफ|परेशान मत करो|तंग मत करो|பயனற்ற|தொல்லை செய்யாதீர்கள்|முட்டாள்/iu.test(t);
  const promise = /\b(discounts?|refund(?:s|ed|ing)?|money back|cashback|free delivery|free shipping|waive (?:the )?(?:delivery )?charge|delivery charge waived|chh?oot|chut|paise wapas|paisa wapas)\b|छूट|रिफंड|पैसे वापस|मुफ़्त|मुफ्त|தள்ளுபடி|பணம் திரும்ப|இலவச/iu.test(t);
  const noCancel=/\b(?:don.t|do not|never|not|no need to)\s+(?:want to\s+)?(?:cancel|return|refuse)\b|\b(?:cancel|return)\s+mat\b|रद्द मत|वापस मत|ரத்து செய்ய வேண்டாம்/iu.test(t);
  const noPrepaid=/\b(?:don.t|do not|not|never|no)\s+(?:want to\s+)?(?:switch to\s+|pay\s+)?(?:prepaid|online|cashless|upi)\b|\b(?:online|prepaid|upi)\s+(?:nahi|nahin|mat)\b|ऑनलाइन[^।,]{0,20}(?:नहीं|मत)|ஆன்லைன[^,.]{0,24}வேண்டாம்/iu.test(t);
  const rto = !noCancel && /\b(cancel( it| this| my order)?|never ordered|not ordered|didn.t order|did not order|don.t want (it|this|the order|delivery)|do not want (it|this|the order|delivery)|refuse|return (?:it|this(?: order)?|the order)|(?:send|ship|take) (?:it|this|the order|the parcel) back|order hi nahi|order nahi kiya|mujhe parcel nahi lena|wapas (le|bhej)|radd karo)\b|ऑर्डर नहीं (किया|करा)|रद्द|वापस ले|नहीं चाहिए|ஆர்டர் செய்யவில்லை|ரத்து|திருப்பி அனுப்ப|எனக்கு(?: இது)? வேண்டாம்|எனக்கு தேவையில்லை/iu.test(t) &&
    (!noPrepaid || /\b(cancel|return|refuse|ordered)\b|रद्द|वापस ले|ஆர்டர் செய்யவில்லை|ரத்து|திருப்பி அனுப்ப/iu.test(t));
  const prepaid = !noPrepaid && /\b(prepaid|pay online|pay by (card|upi|paytm|gpay|google pay|phonepe)|online (pay|payment)|online pay kar|online mein|online se|upi se|cashless|upi|gpay|google pay|phonepe|paytm)\b|ஆன்லைனில்|ஆன்லைன் (பணம்|பேமெண்ட்)|ऑनलाइन (भुगतान|पे|पैसे)|ऑनलाइन में|ऑनलाइन कर/iu.test(t);
  const address = /\b(address|flat|house|plot|street|landmark|pincode|pin code|sector|lane|road|ke paas)\b|पता|पिनकोड|पिन कोड|के पास|முகவரி|பின்கோடு|அருகில்/iu.test(t);
  const delivery=day!==null || !!slot || /\b(reattempt|reschedule|deliver|come again|send it|bhej do|aa jao|anupunga)\b|भेज|आ जाइए|மீண்டும்|அனுப்புங்கள்|வாருங்கள்/iu.test(t);
  const yes=/^(?:👍|👍🏻|👍🏼|👍🏽|👍🏾|👍🏿|yes,? correct|yes confirm(?:ed)?|yes(?:,? that's correct| that is correct)?|y|ok(?:ay)?(?: done| sir)?|confirm(?:ed)?|correct|yes please(?: do it)?|yes confirmed|go ahead(?: please)?|sure(?: thing)?|ok(?:ay)? do it|haan(?:ji| ji| sahi hai| kar do| bilkul)?|ji haan|bilkul|ha(?: ji| sahi hai)?|theek hai(?: ji)?|thik hai|sahi hai|हाँ(?: जी| सही है|, सही है| कर दीजिए)?|हां|ठीक है|सही है|जी हाँ|ஆமா|ஆம்(?:,? சரி)?|ஆமாம்(?: சரி)?|சரி(?: தான்| சரி)?)[\s.!।]*$/iu.test(t);
  const no=/^(no|nope|not correct|nahi|nahin|नहीं|नही|இல்லை|வேண்டாம்)[\s.!।]*$/iu.test(t);
  const offTopic=/\b(cricket|match|score|weather|movie|politics|recommend a (good )?phone)\b|मैच|क्रिकेट|मौसम|மேட்ச்|கிரிக்கெட்|வானிலை/iu.test(t);
  const decline=/^(no thanks|no thank you|not interested|no,? thanks|नहीं धन्यवाद|नहीं, धन्यवाद|வேண்டாம் நன்றி|வேண்டாம், நன்றி|nahi chahiye)[\s.!।]*$/iu.test(t);
  const hasClearReplacement=/\bnot today\b[\s,;]*(?:but\s+)?\b(?:tomorrow|kal)\b/iu.test(t);
  const ambiguousSchedule=!hasClearReplacement && /(?:\b(?:not|except|avoid)\s+(?:today|tomorrow|morning|afternoon|evening|kal|aaj|subah|shaam)|(?:आज|कल|सुबह|शाम)\s*(?:नहीं|मत)|(?:இன்று|நாளை|காலை|மாலை)\s*(?:இல்லை|வேண்டாம்))/iu.test(t);
  const stopConfirmation=stop && !!(day || slot);
  return {stop:stop && !stopConfirmation,stopConfirmation,abuse,promise,rto,prepaid,address,delivery,day,slot,yes,no,offTopic,decline,ambiguousSchedule,noCancel,noPrepaid};
}
export function extractDay(text, now=Date.now()) {
  const t=intentText(text);
  const explicit=t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (explicit) return explicit[1];
  const ordinal=t.match(/\bon\s+(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:floor|cross|main|road|street|lane|block|phase|stage))/iu);
  if (ordinal && Number(ordinal[1])>=1 && Number(ordinal[1])<=31) {
    const today=istDate(now), [year,month]=today.split('-').map(Number);
    let candidate=new Date(Date.UTC(year,month-1,Number(ordinal[1]),12));
    if (candidate.toISOString().slice(0,10)<today) candidate=new Date(Date.UTC(year,month,Number(ordinal[1]),12));
    return candidate.toISOString().slice(0,10);
  }
  let offset=null;
  if (/in (three|3) days|three days (from now|later)|तीन दिन बाद|(?:3|teen) din baad|மூன்று நாட்கள் கழித்து/u.test(t)) offset=3;
  else if (/day after tomorrow|\bparso(n)?\b|परसों|परसो|நாளை மறுநாள்/u.test(t)) offset=2;
  else if (/\btomorrow\b|\bkal\b|कल|நாளை|\bnaalai(?:kku)?\b/u.test(t)) offset=1;
  else if (/\btoday\b|\baaj\b|आज|இன்று/u.test(t)) offset=0;
  if (offset===null) {
    const weekdays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
    const index=weekdays.findIndex(name=>new RegExp('\\b'+name+'\\b','i').test(t));
    if (index>=0) {
      const today=new Date(istDate(now)+'T12:00:00Z').getUTCDay();
      offset=(index-today+7)%7;
    }
  }
  return offset===null ? null : istDate(now,offset);
}
export function extractSlot(text) {
  text=intentText(text);
  if (/\b(morning|subah|savere|kaalai(?:la)?)\b|सुबह|सवेरे|காலை/u.test(text)) return 'morning';
  if (/\b(afternoon|dopahar|dophar)\b|दोपहर|दोपहेर|மதியம்|பிற்பகல்/u.test(text)) return 'afternoon';
  if (/\b(evening|shaam|sham)\b|शाम|மாலை/u.test(text)) return 'evening';
  const clock=text.match(/(?<![\d-])([01]?\d|2[0-3]):[0-5]\d\s*(am|pm)?\b|\b(1[0-2]|[1-9])\s*(am|pm)\b/i);
  if (clock) {
    let hour=Number(clock[1] || clock[3]);
    const period=(clock[2] || clock[4] || '').toLowerCase();
    if (period) { if (hour<1 || hour>12) return null; hour=hour%12+(period==='pm'?12:0); }
    return hour<12?'morning':hour<17?'afternoon':'evening';
  }
  return null;
}
const clean = s => (s || '').replace(/^[\s,.:;।-]+|[\s,.:;।-]+$/gu,'').trim();
const looksLikeAddress = s => /(?:\b(?:flat|house|plot|street|road|lane|sector|apartment|building|block|colony|nagar)\b|\b[a-z]-\d|\d.*[,，]|मकान|घर|வீடு|வீட்ட)/iu.test(s || '');
export function parseAddress(text) {
  let t=normalize(text).replace(/\b(?:pincod|pinocde)\b/gi,'pincode');
  // Address fields are short. Bound parsing work even for adversarial punctuation.
  if (t.length>512) return {line1:null,landmark:null,pincode:null};
  const cityMatch=t.match(/(?:^|[,，;]\s*)(?:city|शहर|நகரம்)\s*[:=]\s*([\p{L}\p{M} .-]{2,80})(?=\s*[,，;]|$)/iu);
  const city=cityMatch ? cityMatch[1].trim() : null;
  if (cityMatch) t=t.replace(cityMatch[0],', ');
  const pins=[...t.matchAll(/(?<!\d)(\d{5,6})(?!\d)/g)];
  const pin=pins.length ? pins[pins.length-1][1] : null;
  t=t.replace(/(?:[,，\s]*(?:pin(?:\s*code)?|pincode|पिनकोड|पिन कोड|பின்கோடு)\s*[:\-]?\s*)?\b\d{5,6}\b.*$/iu,'');
  t=t.replace(/^.*?[।.!]\s+(?=\S)/u,'')
    .replace(/^(?:full address|correct address|address|पता|முகவரி)\s*[:：]\s*/iu,'')
    .replace(/^(?:it is|it's|address is|please\s+(?:use|deliver to|send to)|deliver to)\s+/iu,'');
  t=clean(t);
  let line1=null, landmark=null, m;
  const explicit=t.match(/(?:^|[,，;])\s*(?:landmark(?:\s+(?:is|near|nearby))?|लैंडमार्क|அடையாளம்)\s*[:\-]?\s+(.+)$/iu);
  if (explicit) {
    const prefix=clean(t.slice(0,explicit.index));
    line1=looksLikeAddress(prefix)?prefix:null;
    landmark=clean(explicit[1]);
  } else if ((m=t.match(/^(?:near|nearby|landmark(?: is)?|लैंडमार्क|அடையாளம்)\s*[:\-]?\s+(.+)$/iu))) {
    landmark=clean(m[1]);
  } else if ((m=t.match(/^([^,，]+?)\s+(?:ke paas|के पास|அருகில்|பக்கத்தில்)$/iu))) {
    landmark=clean(m[1]);
  } else if ((m=t.match(/^(.*?)\s*[,，]\s*(?:near|landmark(?: is)?|nearby|opposite|beside|behind|across from|ke saamne|ke peeche|के पास|के सामने|के पीछे|அருகில்|எதிரில்|பின்னால்)\s*[:\-]?\s*(.+)$/iu))) {
    line1=clean(m[1]); landmark=clean(m[2]);
  } else if ((m=t.match(/^(.*)\s*[,，]\s*([^,，]+?)\s+(?:ke paas|के पास|की पास|அருகில்|பக்கத்தில்)$/iu))) {
    line1=clean(m[1]); landmark=clean(m[2]);
  } else if ((m=t.match(/^(.*?)\s+\b(?:near|opposite|beside|behind|across from)\s+(.+)$/iu))) {
    line1=clean(m[1]); landmark=clean(m[2]);
  } else {
    const cleaned=clean(t);
    if (looksLikeAddress(cleaned) && cleaned.length>=5) line1=cleaned;
  }
  if (line1 && !looksLikeAddress(line1)) line1=null;
  return {line1,landmark,pincode:pin,...(city?{city}:{})};
}

const words={
  en:{
    intro:'Hello, this is the delivery desk for {brand}. ',
    CUSTOMER_NOT_REACHABLE:'We could not reach you for your delivery. Would you like another attempt? Please share a day and morning, afternoon or evening.',
    ADDRESS_ISSUE:'The courier had trouble finding your address. Please share the house or flat number, street, a nearby landmark and the 6-digit pincode.',
    COD_NOT_READY:'The courier could not collect cash. Would you like to switch to online payment? The TMS will send the payment link.',
    CUSTOMER_REFUSED:'The delivery was marked refused. If this was a mistake, tell us a day and slot for another attempt. You can also confirm the return.',
    FUTURE_DELIVERY_REQUESTED:'We can arrange another attempt within three days. Which day and slot works for you?',
    slot:'Please choose today, tomorrow or the day after tomorrow, and a morning, afternoon or evening slot. Sundays are unavailable.',
    address:'Please share the complete house or flat number, street, landmark and 6-digit pincode.',
    pin:'That pincode could not be served or is incomplete. Please send the correct 6-digit pincode.',
    landmark:'What nearby landmark should the courier look for?',
    city:'Which city is the delivery address in?',
    confirm:'Please confirm {value}. Reply yes to proceed or send a correction.',
    done:'Done. {value} has been updated in the transport system.',
    opt:'You are opted out. We will not message you again.',
    optClarify:'I can stop messages or continue arranging delivery. Reply STOP to opt out, or send a day and slot to continue.',
    close:'I understand. I will close this chat. The delivery desk can help if needed.',
    promise:'I cannot offer refunds, discounts or free delivery. I can help arrange another attempt or confirm a return.',
    redirect:'I can help with this delivery. Please share what needs to change or whether you want to return it.',
    remind:'A quick reminder about your delivery. Reply here if you would like help with the next step.',
    human:'I have passed this to the delivery desk for review.',
    pending:'Your request is being checked with the transport system. The delivery desk will follow up if needed.',
    correction:'No change was made. Please send the corrected details.',
    doneAlready:'This request has already been handled.'
  },
  hinglish:{
    intro:'Namaste, {brand} ki delivery desk se. ',
    CUSTOMER_NOT_REACHABLE:'Aapki delivery ke liye contact nahi ho paya. Kya dobara attempt chahiye? Din aur subah, dopahar ya shaam ka slot batayein.',
    ADDRESS_ISSUE:'Courier ko address dhoondhne mein dikkat hui. House ya flat number, street, landmark aur 6 digit pincode bhejiye.',
    COD_NOT_READY:'Cash payment nahi ho payi. Kya online payment par switch karna hai? Payment link TMS bhejega.',
    CUSTOMER_REFUSED:'Delivery refused mark hui thi. Agar galti thi toh din aur slot batayein, ya return confirm karein.',
    FUTURE_DELIVERY_REQUESTED:'Teen din ke andar dobara delivery ho sakti hai. Kaunsa din aur slot theek rahega?',
    slot:'Aaj, kal ya parso aur subah, dopahar ya shaam ka slot batayein. Sunday available nahi hai.',
    address:'House ya flat number, street, landmark aur 6 digit pincode bhejiye.',
    pin:'Yeh pincode incomplete hai ya serviceable nahi hai. Sahi 6 digit pincode bhejiye.',
    landmark:'Courier ke liye paas ka landmark batayein.',
    city:'Delivery address ka shehar batayein.',
    confirm:'{value} confirm karein. Haan likhein ya details correct karein.',
    done:'Ho gaya. {value} TMS mein update ho gaya hai.',
    opt:'Aap opt out ho gaye hain. Ab hum message nahi bhejenge.',
    optClarify:'Messages band kar sakte hain ya delivery arrange kar sakte hain. Opt out ke liye STOP likhein, warna din aur slot bhejein.',
    close:'Samajh gaya. Main chat close kar raha hoon. Zarurat ho toh delivery desk madad karegi.',
    promise:'Refund, discount ya free delivery ka promise nahi kar sakte. Dobara attempt ya return mein madad kar sakte hain.',
    redirect:'Main delivery mein madad kar sakta hoon. Kya change karna hai ya return chahiye?',
    remind:'Delivery ke baare mein ek reminder. Madad chahiye toh yahin reply karein.',
    human:'Maine ise delivery desk ko bhej diya hai.',
    pending:'TMS mein request check ho rahi hai. Zarurat hui toh delivery desk follow up karegi.',
    correction:'Koi change nahi hua. Sahi details bhejiye.',
    doneAlready:'Yeh request pehle hi handle ho chuki hai.'
  },
  hi:{
    intro:'नमस्ते, {brand} की डिलीवरी डेस्क से। ',
    CUSTOMER_NOT_REACHABLE:'डिलीवरी के लिए आपसे संपर्क नहीं हो पाया। क्या दोबारा प्रयास चाहिए? दिन और सुबह, दोपहर या शाम का समय बताएं।',
    ADDRESS_ISSUE:'कूरियर को पता ढूँढने में दिक्कत हुई। मकान या फ्लैट नंबर, सड़क, नज़दीकी लैंडमार्क और 6 अंकों का पिनकोड भेजें।',
    COD_NOT_READY:'नकद भुगतान नहीं हो पाया। क्या ऑनलाइन भुगतान करना चाहेंगे? भुगतान लिंक सिस्टम भेजेगा।',
    CUSTOMER_REFUSED:'डिलीवरी मना की गई थी। अगर यह गलती है तो नया दिन और समय बताएं, या वापसी की पुष्टि करें।',
    FUTURE_DELIVERY_REQUESTED:'तीन दिनों के भीतर दोबारा डिलीवरी हो सकती है। कौन सा दिन और समय ठीक रहेगा?',
    slot:'आज, कल या परसों और सुबह, दोपहर या शाम का समय बताएं। रविवार उपलब्ध नहीं है।',
    address:'मकान या फ्लैट नंबर, सड़क, लैंडमार्क और 6 अंकों का पिनकोड भेजें।',
    pin:'यह पिनकोड अधूरा है या सेवा उपलब्ध नहीं है। सही 6 अंकों का पिनकोड भेजें।',
    landmark:'पास का लैंडमार्क बताएं।',
    city:'डिलीवरी के पते का शहर बताएं।',
    confirm:'{value} की पुष्टि करें। हाँ लिखें या सुधार भेजें।',
    done:'हो गया। {value} सिस्टम में अपडेट हो गया है।',
    opt:'आपके संदेश बंद कर दिए गए हैं। अब हम आपको संदेश नहीं भेजेंगे।',
    optClarify:'हम संदेश रोक सकते हैं या डिलीवरी जारी रख सकते हैं। ऑप्ट आउट के लिए STOP लिखें, वरना दिन और समय बताएं।',
    close:'समझ गया। मैं यह चैट बंद कर रहा हूँ। ज़रूरत हो तो डिलीवरी डेस्क मदद कर सकती है।',
    promise:'रिफंड, छूट या मुफ्त डिलीवरी का वादा नहीं कर सकते। दोबारा प्रयास या वापसी में मदद कर सकते हैं।',
    redirect:'मैं डिलीवरी में मदद कर सकता हूँ। क्या बदलना है या वापसी चाहिए?',
    remind:'आपकी डिलीवरी के बारे में एक याद दिलाना था। मदद चाहिए तो यहीं जवाब दें।',
    human:'इसे डिलीवरी डेस्क को भेज दिया गया है।',
    pending:'सिस्टम में अनुरोध की जाँच हो रही है। ज़रूरत होने पर डेस्क संपर्क करेगी।',
    correction:'कोई बदलाव नहीं हुआ। सही जानकारी भेजें।',
    doneAlready:'इस अनुरोध पर पहले ही कार्रवाई हो चुकी है।'
  },
  ta:{
    intro:'வணக்கம், {brand} டெலிவரி மையத்திலிருந்து. ',
    CUSTOMER_NOT_REACHABLE:'டெலிவரிக்காக உங்களைத் தொடர்புகொள்ள முடியவில்லை. மீண்டும் டெலிவரி வேண்டுமா? நாள் மற்றும் காலை, மதியம் அல்லது மாலை நேரத்தைச் சொல்லுங்கள்.',
    ADDRESS_ISSUE:'கூரியருக்கு முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீடு அல்லது பிளாட் எண், தெரு, அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடு அனுப்புங்கள்.',
    COD_NOT_READY:'ரொக்கப் பணம் பெற முடியவில்லை. ஆன்லைனில் செலுத்த விரும்புகிறீர்களா? கட்டண இணைப்பை அமைப்பு அனுப்பும்.',
    CUSTOMER_REFUSED:'டெலிவரி மறுக்கப்பட்டதாக உள்ளது. அது தவறு என்றால் புதிய நாள் மற்றும் நேரத்தைச் சொல்லுங்கள், அல்லது திருப்பி அனுப்புவதை உறுதிசெய்யுங்கள்.',
    FUTURE_DELIVERY_REQUESTED:'மூன்று நாட்களுக்குள் மீண்டும் டெலிவரி செய்யலாம். எந்த நாள், எந்த நேரம் வசதியாக இருக்கும்?',
    slot:'இன்று, நாளை அல்லது நாளை மறுநாள் மற்றும் காலை, மதியம் அல்லது மாலை நேரத்தைச் சொல்லுங்கள். ஞாயிறு கிடையாது.',
    address:'வீடு அல்லது பிளாட் எண், தெரு, அடையாளம் மற்றும் 6 இலக்க பின்கோடு அனுப்புங்கள்.',
    pin:'இந்த பின்கோடு முழுமையில்லை அல்லது சேவை இல்லை. சரியான 6 இலக்க பின்கோடு அனுப்புங்கள்.',
    landmark:'அருகிலுள்ள அடையாளத்தைச் சொல்லுங்கள்.',
    city:'டெலிவரி முகவரியின் நகரத்தைச் சொல்லுங்கள்.',
    confirm:'{value} என்பதை உறுதிசெய்யவும். ஆம் என்று எழுதுங்கள் அல்லது திருத்தம் அனுப்புங்கள்.',
    done:'முடிந்தது. {value} அமைப்பில் புதுப்பிக்கப்பட்டது.',
    opt:'நீங்கள் விலகிவிட்டீர்கள். இனி நாங்கள் செய்தி அனுப்பமாட்டோம்.',
    optClarify:'செய்திகளை நிறுத்தலாம் அல்லது டெலிவரியைத் தொடரலாம். விலக STOP என்று எழுதுங்கள் அல்லது நாள் மற்றும் நேரத்தை அனுப்புங்கள்.',
    close:'புரிகிறது. இந்த உரையாடலை முடிக்கிறேன். தேவைப்பட்டால் டெலிவரி மையம் உதவும்.',
    promise:'பணத் திருப்புதல், தள்ளுபடி அல்லது இலவச டெலிவரிக்கு உறுதி அளிக்க முடியாது. மீண்டும் முயற்சி அல்லது திருப்பி அனுப்ப உதவலாம்.',
    redirect:'இந்த டெலிவரிக்கு உதவ முடியும். என்ன மாற்றம் வேண்டும் அல்லது திருப்பி அனுப்ப வேண்டுமா?',
    remind:'உங்கள் டெலிவரி குறித்த நினைவூட்டல். உதவி வேண்டுமெனில் இங்கே பதிலளிக்கவும்.',
    human:'இதை டெலிவரி மையத்துக்கு அனுப்பியுள்ளேன்.',
    pending:'கோரிக்கை அமைப்பில் சரிபார்க்கப்படுகிறது. தேவைப்பட்டால் மையம் தொடர்புகொள்ளும்.',
    correction:'மாற்றம் செய்யவில்லை. சரியான விவரங்களை அனுப்புங்கள்.',
    doneAlready:'இந்தக் கோரிக்கை ஏற்கனவே கையாளப்பட்டது.'
  }
};
export function say(lang,key,vars={}) {
  let s=(words[lang] || words.en)[key] || words.en[key] || words.en.redirect;
  for(const [k,v] of Object.entries(vars)) s=s.replaceAll('{'+k+'}',String(v));
  return s;
}
export function validDateChoice(date,slot,now=Date.now()) { return validSlotDate(date,slot,now); }

