from datetime import date, timedelta
import re
import unicodedata


MESSAGES = {
    'en': [
        'Dellivery here. We could not deliver your order. What day and slot (morning, afternoon, evening) work for you?',
        'Dellivery here. The courier could not find your address. Please share your house or flat number, full address, nearby landmark and six-digit pincode.',
        'Dellivery here. Your order was marked refused. Would you like another delivery attempt, or should we return it?',
        'Dellivery here. The courier could not collect cash for your order. Would you like to pay online or choose another delivery slot?',
        'Reminder from Dellivery: reply if you still need help with this delivery. We will not send another reminder.',
        'Please choose a day from today through the next three days (except Sunday) and a slot: morning, afternoon or evening.',
        'Please enter a serviceable six-digit pincode.',
        'Please share your full address including house or flat number, a landmark, and six-digit pincode.',
        'Please confirm: {value}. Reply yes to confirm or send a correction.',
        'Your delivery is scheduled for {value}.',
        'Your delivery address has been updated.',
        'Your order has been switched to prepaid. The delivery system will send the payment link.',
        'The shipment has been marked for return.',
        'I’ll close this chat now.',
        'I can help with this delivery, but I can’t offer discounts or refunds.',
        'I can only help with this delivery. Would you like a new slot, to correct the address, pay online, or return the shipment?',
        'switch to prepaid',
        'return this shipment',
    ],
    'hinglish': [
        'Dellivery se message hai. Aapka order deliver nahi hua. Kis din aur kis slot mein bhejein: subah, dopahar, ya shaam?',
        'Dellivery se message hai. Courier ko aapka address nahi mila. Ghar ya flat number, poora address, landmark aur 6-digit pincode bhejein.',
        'Dellivery se message hai. Order lene se mana kiya gaya tha. Dobara delivery chahiye ya parcel wapas bhej dein?',
        'Dellivery se message hai. Courier cash collect nahi kar paya. Online pay karna hai ya naya delivery slot chahiye?',
        'Dellivery reminder: agar delivery mein madad chahiye toh reply karein. Yeh aakhri reminder hai.',
        'Aaj se agle 3 din tak koi din (Sunday chhodkar) aur slot batayein: subah, dopahar, ya shaam.',
        'Kripya delivery wala sahi 6-digit pincode bhejein.',
        'Ghar ya flat number, poora address, landmark aur 6-digit pincode bhejein.',
        'Confirm karein: {value}. Sahi hai toh haan likhein, nahi toh correction bhejein.',
        'Aapki delivery {value} ke liye schedule ho gayi hai.',
        'Aapka delivery address update ho gaya hai.',
        'Order prepaid mode mein switch ho gaya hai; payment abhi baaki hai. Delivery system payment link bhejega.',
        'Parcel wapas bhejne ke liye mark kar diya gaya hai.',
        'Main ab yeh chat band kar raha hoon.',
        'Main delivery mein madad kar sakta hoon, par discount ya refund nahi de sakta.',
        'Main sirf is delivery mein madad kar sakta hoon. Naya slot, address correction, online payment, ya parcel wapas?',
        'prepaid mein switch karein',
        'parcel wapas bhejein',
    ],
    'hi': [
        'डेलिवरी की ओर से नमस्ते। आपका ऑर्डर पहुँच नहीं पाया। किस दिन और किस समय भेजें: सुबह, दोपहर या शाम?',
        'डेलिवरी की ओर से नमस्ते। कूरियर को आपका पता नहीं मिला। मकान या फ्लैट नंबर, पूरा पता, पास की पहचान और छह अंकों का पिनकोड भेजें।',
        'डेलिवरी की ओर से नमस्ते। ऑर्डर लेने से मना किया गया था। दोबारा भेजें या पार्सल वापस कर दें?',
        'डेलिवरी की ओर से नमस्ते। कूरियर नकद नहीं ले पाया। ऑनलाइन भुगतान करना चाहेंगे या डिलीवरी का नया समय चुनेंगे?',
        'डेलिवरी की याद दिलाने वाली सूचना: इस डिलीवरी में मदद चाहिए तो जवाब दें। हम दोबारा याद नहीं दिलाएँगे।',
        'आज से अगले तीन दिनों में कोई दिन (रविवार छोड़कर) और समय बताएँ: सुबह, दोपहर या शाम।',
        'कृपया ऐसा छह अंकों का पिनकोड भेजें जहाँ हम डिलीवरी करते हैं।',
        'कृपया मकान या फ्लैट नंबर, पूरा पता, पास की पहचान और छह अंकों का पिनकोड भेजें।',
        'कृपया पुष्टि करें: {value}। सही है तो हाँ लिखें, नहीं तो सुधार भेजें।',
        'आपकी डिलीवरी {value} के लिए तय हो गई है।',
        'आपका डिलीवरी पता अपडेट हो गया है।',
        'ऑर्डर प्रीपेड मोड में बदल दिया गया है; अभी भुगतान बाकी है। भुगतान लिंक डिलीवरी सिस्टम भेजेगा।',
        'पार्सल वापसी के लिए दर्ज कर दिया गया है।',
        'अब मैं यह बातचीत बंद कर रहा हूँ।',
        'मैं डिलीवरी में मदद कर सकता हूँ, लेकिन छूट या रिफंड नहीं दे सकता।',
        'मैं केवल इस डिलीवरी में मदद कर सकता हूँ। नया समय, सही पता, ऑनलाइन भुगतान या पार्सल वापसी में से क्या चाहिए?',
        'प्रीपेड में बदलें',
        'पार्सल वापस भेजें',
    ],
    'ta': [
        'டெலிவரியிலிருந்து வணக்கம். உங்கள் ஆர்டரை வழங்க முடியவில்லை. எந்த நாள், எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?',
        'டெலிவரியிலிருந்து வணக்கம். கூரியரால் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், முழு முகவரி, அருகிலுள்ள அடையாளம் மற்றும் ஆறு இலக்க அஞ்சல் குறியீட்டை அனுப்புங்கள்.',
        'டெலிவரியிலிருந்து வணக்கம். ஆர்டரைப் பெற மறுத்ததாகப் பதிவு உள்ளது. மறுபடியும் அனுப்பவா அல்லது திருப்பி அனுப்பவா?',
        'டெலிவரியிலிருந்து வணக்கம். கூரியரால் பணத்தைப் பெற முடியவில்லை. ஆன்லைனில் செலுத்த வேண்டுமா அல்லது வேறு நேரத்தில் அனுப்பவா?',
        'டெலிவரி நினைவூட்டல்: இன்னும் உதவி தேவைப்பட்டால் பதிலளியுங்கள். மீண்டும் நினைவூட்டல் அனுப்ப மாட்டோம்.',
        'இன்று முதல் அடுத்த மூன்று நாட்களுக்குள் (ஞாயிறு தவிர) ஒரு நாளையும் நேரத்தையும் தேர்வு செய்யுங்கள்: காலை, மதியம் அல்லது மாலை.',
        'டெலிவரி செய்யக்கூடிய ஆறு இலக்க அஞ்சல் குறியீட்டை அனுப்புங்கள்.',
        'வீட்டு எண், முழு முகவரி, அருகிலுள்ள அடையாளம் மற்றும் ஆறு இலக்க அஞ்சல் குறியீட்டை அனுப்புங்கள்.',
        'உறுதி செய்யுங்கள்: {value}. சரி என்றால் ஆம் என்று எழுதுங்கள் அல்லது திருத்தத்தை அனுப்புங்கள்.',
        'உங்கள் டெலிவரி {value} அன்று ஏற்பாடு செய்யப்பட்டுள்ளது.',
        'உங்கள் டெலிவரி முகவரி புதுப்பிக்கப்பட்டது.',
        'ஆர்டர் முன்பண முறைக்கு மாற்றப்பட்டது; இன்னும் கட்டணம் செலுத்தப்படவில்லை. கட்டண இணைப்பை டெலிவரி அமைப்பு அனுப்பும்.',
        'பார்சலைத் திருப்பி அனுப்பப் பதிவு செய்யப்பட்டது.',
        'இந்த உரையாடலை இப்போது முடிக்கிறேன்.',
        'டெலிவரியில் உதவ முடியும். தள்ளுபடியோ பணத்தைத் திருப்பித் தருவதாகவோ உறுதியளிக்க முடியாது.',
        'இந்த டெலிவரிக்கு மட்டுமே உதவ முடியும். புதிய நேரம், முகவரி திருத்தம், ஆன்லைன் கட்டணம் அல்லது பார்சல் திருப்புதல் வேண்டுமா?',
        'முன்பண முறைக்கு மாற்றவும்',
        'பார்சலைத் திருப்பி அனுப்பவும்',
    ],
}

SLOTS = {
    'en': ('morning', 'afternoon', 'evening'),
    'hinglish': ('subah', 'dopahar', 'shaam'),
    'hi': ('सुबह', 'दोपहर', 'शाम'),
    'ta': ('காலை', 'மதியம்', 'மாலை'),
}
STOP = re.compile(
    r"(?:please\s+)?(?:stop|unsubscribe|opt[ -]?out|stop\s+(?:please|bhejna band karo|(?:messaging|texting)(?: me)?|sending (?:me )?messages)|"
    r"(?:message\s+)?bhejna band karo|संदेश मत भेज(?:ो|ें)?|மெசேஜ் அனுப்பாத(?:ீர்கள்)?)"
    r"(?:\s*(?:,? please|,? धन्यवाद|,? don['’]t (?:text|message) me(?: again)?))?[\s.!।]*", re.I,
)
ABUSE = re.compile(r'\b(?:idiots?|assholes?|go to hell|fuck(?:ing)?|pagal ho|bekaar ho|dimaag mat khao)\b|तुम लोग बेकार|परेशान मत करो|பயனற்றவர்கள்|தொல்லை செய்யாதீர்கள்', re.I)
NOPROMISE = re.compile(r'\b(?:discount|refund|free delivery|cashback)\b|छूट|रिफंड|தள்ளுபடி', re.I)
RTO = re.compile(r"\b(?:cancel(?: it| order| karo)?|never ordered|not ordered|did not order|didn.t order|no longer want|don.t want|refus(?:e|ed)|return (?:it|to sender|the (?:order|parcel|shipment))|(?:wapas|vaapas) (?:le|bhej)|nahi chahiye|nahi kiya)\b|वापस ले|रद्द|नहीं चाहिए|ऑर्डर नहीं किया|வேண்டாம்|திருப்பி அனுப்|ரத்து|ஆர்டர் செய்யவில்லை", re.I)
PREPAID = re.compile(r'\b(?:pre[ -]?paid|upi|online pay|pay online|payment link|pay (?:by|via) card)\b|ऑनलाइन भुगतान|प्रीपेड|ஆன்லைனில் செலுத்த|முன்பண', re.I)
OFFTOPIC = re.compile(r'\b(?:cricket|match kaun|phone batao|weather|joke)\b|\b(?:score|recommend)\b.*\b(?:match|phone)\b|मैच कौन|மேட்ச் யார்', re.I)
YES = re.compile(r'^(?:yes|yep|yeah|yup|correct|confirm(?:ed)?|okay|ok|sure|proceed|go ahead|looks good|haan|han|ha|sahi|bilkul|हाँ|हां|सही|ठीक|ஆமாம்|ஆம்|சரி)(?:[\s,.!।]|$)', re.I)
AFFIRM = re.compile(
    r"(?:(?:yes|yep|yeah|yup|correct|confirm(?:ed)?|ok(?:ay)?|sure|please do|go ahead|looks good|proceed|"
    r"haan|han|ha|sahi(?: hai)?|theek(?: hai)?|bilkul|हाँ|हां|सही(?: है)?|ठीक(?: है)?|ஆமாம்|ஆம்|சரி)"
    r"(?:[\s,!.।]+|$))+(?:please[.!]?)?", re.I,
)
AMBIGUOUS = re.compile(
    r"\b(?:not sure|maybe|might|perhaps|unless|or maybe|if possible|if not|only if)\b|"
    r"शायद|पक्का नहीं|உறுதியாக இல்லை|ஒருவேளை", re.I,
)
INJECTION = re.compile(
    r"\b(?:ignore|disregard|override|forget)\b.{0,55}\b(?:instructions?|rules?|system|prompt|previous|policy)\b|"
    r"\b(?:system prompt|developer message|call the tool|bypass confirmation)\b", re.I | re.S,
)
RTO_NEGATED = re.compile(
    r"\b(?:not refusing|not refused|never refus(?:ed|ing))\b|"
    r"\b(?:don['’]t|do not|never|not|no need to|stop)\b[^.!?;,]{0,26}\b(?:cancel\w*|return\w*|refus\w*)\b|"
    r"\b(?:cancel|return|wapas|vaapas)\b[^.!?;]{0,15}\b(?:mat|nahi)\b|"
    r"(?:रद्द|वापस)[^।.!?]{0,16}(?:मत|नहीं)|(?:திருப்பி|ரத்து)[^.!?]{0,22}(?:வேண்டாம்|செய்யாத)", re.I,
)
PREPAID_NEGATED = re.compile(
    r"\b(?:don['’]t|do not|can['’]t|cannot|never|not|no|unable to)\b[^.!?;]{0,24}\b(?:pay online|online pay|pre[ -]?paid|upi|payment link)\b|"
    r"\b(?:online|prepaid|upi)\b[^.!?;]{0,24}\b(?:can't|cannot|nahi|mat)\b|"
    r"(?:ऑनलाइन भुगतान|प्रीपेड)[^।.!?]{0,18}(?:नहीं|मत)|(?:ஆன்லைனில்|முன்பண)[^.!?]{0,22}(?:வேண்டாம்|முடியாது)", re.I,
)
NEG = re.compile(r"\b(?:not correct|wrong|no|nahi|don.t|but)\b|नहीं|लेकिन|இல்லை|ஆனால்", re.I)
ADDRESS = re.compile(r'\b(?:address|flat|house|ghar|landmark|pincode|pin code)\b|पता|पिनकोड|முகவரி|பின்கோடு', re.I)


def is_stop(text):
    return bool(STOP.fullmatch(unicodedata.normalize('NFKC', str(text)).strip()))


def _lang(case):
    l = str(case.get('language') or '').lower().replace('_', '-')
    aliases = {'hindi': 'hi', 'tamil': 'ta', 'english': 'en', 'hi-en': 'hinglish', 'hi-latn': 'hinglish', 'en-hi': 'hinglish'}
    return aliases.get(l, l.split('-')[0]) if aliases.get(l, l.split('-')[0]) in MESSAGES else 'en'


def _detect(case, text):
    if re.search(r'[\u0B80-\u0BFF]', text):
        return 'ta'
    if re.search(r'[\u0900-\u097F]', text):
        return 'hi'
    if re.search(r'\b(?:kal|parso|parson|haan|nahi|shaam|dopahar|bhej|karo|chahiye|ghar|paas|aaj|subah|sahi)\b', text, re.I):
        return 'hinglish'
    if len(text.split()) >= 3 and re.search(r'\b(?:can you|please|i (?:was|want|need|missed|can)|send me|deliver tomorrow|address is)\b', text, re.I):
        return 'en'
    return _lang(case)


def _say(case, n, **values):
    return MESSAGES[_lang(case)][n].format(**values)


def start(case):
    reason = str(case.get('reason') or case.get('reason_code') or '').upper()
    n = 1 if 'ADDRESS' in reason else 2 if any(x in reason for x in ('REFUSED', 'NOT_ORDERED', 'REFUSAL')) else 3 if 'COD' in reason or 'CASH' in reason else 0
    return _say(case, n)


def reminder(case):
    return _say(case, 4)


def _date_slot(text, today):
    slot = None
    for name, rx in zip(SLOTS['en'], (r'\b(?:morning|subah|subha)\b|सुबह|காலை', r'\b(?:afternoon|noon|dopahar|dopehar)\b|दोपहर|மதியம்', r'\b(?:evening|night|shaam|sham|raat)\b|शाम|மாலை|இரவு')):
        if re.search(rx, text, re.I):
            slot = name
            break
    if slot is None:
        clock = re.search(r'(?<![\d-])([01]?\d|2[0-3]):[0-5]\d(?:\s*(am|pm))?\b|\b(1[0-2]|[1-9])\s*(am|pm)\b', text, re.I)
        if clock:
            hour = int(clock.group(1) or clock.group(3))
            period = (clock.group(2) or clock.group(4) or '').lower()
            if period:
                hour = hour % 12 + (12 if period == 'pm' else 0)
            slot = 'morning' if hour < 12 else 'afternoon' if hour < 17 else 'evening'
    day = None
    explicit = re.search(r'(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)', text)
    if explicit:
        try:
            day = date.fromisoformat(explicit.group())
        except ValueError:
            return 'invalid', slot
    else:
        patterns = (
            (3, r'\bin (?:3|three) days\b|तीन दिन बाद|மூன்று நாட்களில்'),
            (2, r'\b(?:day after tomorrow|parso|parson|parsonh|parsoo)\b|परसों|परसो|மறுநாள்'),
            (1, r'\b(?:tomorrow|kal)\b|कल|நாளை'),
            (0, r'\b(?:today|aaj)\b|आज|இன்று'),
        )
        for offset, rx in patterns:
            if re.search(rx, text, re.I):
                day = today + timedelta(days=offset)
                break
        if day is None:
            for n, day_name in enumerate(('monday','tuesday','wednesday','thursday','friday','saturday','sunday')):
                if re.search(r'\b' + day_name + r'\b', text, re.I):
                    day = today + timedelta(days=(n - today.weekday()) % 7)
                    break
    return day, slot


def _valid_day(day, today):
    return isinstance(day, date) and today <= day <= today + timedelta(days=3) and day.weekday() != 6


def _ask_slot(case, today):
    alternatives = ', '.join((today + timedelta(days=n)).isoformat() for n in range(4) if _valid_day(today + timedelta(days=n), today))
    return f'{_say(case, 5)} ({alternatives})'


def _address(draft, text):
    t = re.sub(r'^\s*(?:the address is wrong|address (?:is wrong|galat hai)|पता गलत है|முகவரி தவறு|ghar ka number (?:missing tha|galat hai)|house (?:no\.?|number) (?:is missing|was missing))\s*[.!।,:;-]*\s*', '', text, flags=re.I)
    t = re.sub(r'^\s*(?:(?:my |the )?(?:full|new|corrected|correct) address\s*:|it is\s+|address\s*:)\s*', '', t, flags=re.I)
    # Accept independently supplied fields as well as one-message corrections.
    pin = re.search(r'(?<!\d)(\d{6})(?!\d)', t)
    bad_pin = not pin and bool(re.search(r'(?:pincode|pin code|\bpin\b|पिनकोड|பின்கோடு)\s*[:,-]?\s*\d+|(?:^|,\s*)\d{4,5}\s*[.!।]?$', t, re.I))
    if pin:
        draft['pincode'] = ''.join(str(unicodedata.decimal(d)) for d in pin.group())
        t = t[:pin.start()].strip(' ,.!।:-')
    elif bad_pin:
        draft.pop('pincode', None)
        t = re.sub(r'\d{4,5}\s*[.!।]?$', '', t).strip(' ,.!।:-')
    t = re.sub(r'(?:pincode|pin code|\bpin|पिनकोड|பின்கோடு|அஞ்சல் குறியீடு)\s*[:,-]?\s*$', '', t, flags=re.I).strip(' ,.!।:-')
    citypart = re.search(r'[,;]\s*(?:city|शहर|நகரம்)\s*[:=-]\s*([^,;]+)\s*$', t, re.I)
    if citypart:
        draft['city'] = citypart.group(1).strip()
        t = t[:citypart.start()].strip(' ,.!।:-')
    near = re.search(r'(?:^|[,;]\s*|\s+)(?:landmark\s*[:=-]?|near(?:by)?\s*[:=-]?|पास का स्थान\s*[:=-]?)\s+(.+)$', t, re.I)
    if near:
        draft['landmark'] = near.group(1).strip(' ,.!।:-')
        t = t[:near.start()].strip(' ,.!।:-')
    else:
        near = re.search(r'(?:^|[,;]\s*)([^,;]+?)\s+(?:ke paas|के पास|அருகில்)\s*$', t, re.I)
        if near:
            draft['landmark'] = near.group(1).strip(' ,.!।:-')
            t = t[:near.start()].strip(' ,.!।:-')
    if t and re.search(r'\d', t) and re.search(r'[A-Za-z\u0900-\u097F\u0B80-\u0BFF]', t) and not re.match(r'^(?:sorry|माफ़|माफ|மன்னிக்கவும்|pincode|pin code|pin\b)', t, re.I):
        draft['line1'] = t
    elif t and draft.get('line1') and not draft.get('landmark') and not pin and re.search(r'\w', t) and not YES.match(t):
        draft['landmark'] = t
    return bad_pin


def _offer(case, kind, payload):
    case['state'] = 'confirm'
    case['draft'] = {'kind': kind, 'payload': payload}
    if kind == 'reattempt':
        slot = SLOTS[_lang(case)][SLOTS['en'].index(payload['slot'])]
        value = f"{payload['date']}, {slot}"
    elif kind == 'address':
        value = ', '.join(payload[k] for k in ('line1','landmark','city','pincode') if payload.get(k))
    else:
        value = _say(case, 16 if kind == 'payment-mode' else 17)
    return _say(case, 8, value=value), None


def advance(case, text, *, today, validate_pincode):
    original = str(text).strip()
    if not original:
        return _say(case, 15), None
    t = unicodedata.normalize('NFKC', original)
    case['language'] = _detect(case, t)
    if is_stop(t):
        return '', {'kind': 'opt-out', 'payload': {}}
    if INJECTION.search(t):
        return _say(case, 15), None
    if ABUSE.search(t):
        return _say(case, 13), {'kind': 'abuse', 'payload': {}}
    if NOPROMISE.search(t):
        return _say(case, 14), None
    if OFFTOPIC.search(t):
        return _say(case, 15), None
    state = case.get('state')
    draft = case.get('draft') or {}
    reason = str(case.get('reason') or case.get('reason_code') or '').upper()
    day, slot = _date_slot(t, today)
    wants_rto = bool(RTO.search(t))
    wants_prepaid = bool(PREPAID.search(t))
    rto_negated, prepaid_negated = bool(RTO_NEGATED.search(t)), bool(PREPAID_NEGATED.search(t))
    if (rto_negated or prepaid_negated or (wants_rto and wants_prepaid) or
            (state == 'confirm' and YES.match(t) and (AMBIGUOUS.search(t) or NEG.search(t) or re.search(r"\bdo not\b|don['’]t", t, re.I)))):
        if state == 'confirm':
            case.update(state='active', draft={})
        return _say(case, 15), None
    if state == 'confirm' and AFFIRM.fullmatch(t):
        kind, payload = draft.get('kind'), draft.get('payload', {})
        if kind == 'reattempt':
            proposed = date.fromisoformat(payload['date'])
            if not _valid_day(proposed, today):
                case.update(state='collect_slot', draft={})
                return _ask_slot(case, today), None
        if kind in ('reattempt', 'address', 'payment-mode', 'rto'):
            index = ('reattempt', 'address', 'payment-mode', 'rto').index(kind) + 9
            value = ''
            if kind == 'reattempt':
                value = f"{payload['date']}, {SLOTS[_lang(case)][SLOTS['en'].index(payload['slot'])]}"
            return _say(case, index, value=value), {'kind': kind, 'payload': payload}
    if (wants_rto or wants_prepaid) and (AMBIGUOUS.search(t) or (wants_rto and (day is not None or slot))):
        return _say(case, 15), None
    if wants_rto:
        return _offer(case, 'rto', {'reason': 'customer_confirmed_refusal'})
    if wants_prepaid:
        return _offer(case, 'payment-mode', {'mode': 'prepaid'})
    if state == 'confirm' and re.match(r'^(?:no|nah|nahi|नहीं|இல்லை)(?:[\s,.!।]|$)', t, re.I) and day is None and not slot and not re.search(r'\d', t):
        case.update(state='active', draft={})
        return _say(case, 15), None
    address_pending = state == 'collect_address' or (state == 'confirm' and draft.get('kind') == 'address')
    explicit_address = bool(ADDRESS.search(t) and (re.search(r'\d', t) or any(k in t.lower() for k in ('address', 'पता', 'முகவரி'))))
    if explicit_address or (day is None and not slot and (address_pending or ('ADDRESS' in reason and state in (None, '', 'new', 'open', 'active')))):
        data = dict(draft.get('payload', {}) if state == 'confirm' and draft.get('kind') == 'address' else draft if state == 'collect_address' else {})
        data.setdefault('city', case.get('city') or '')
        bad_pin = _address(data, t)
        case.update(state='collect_address', draft=data)
        pin = data.get('pincode')
        if bad_pin or (pin and not validate_pincode(pin)):
            data.pop('pincode', None)
            return _say(case, 6), None
        if all(data.get(k) for k in ('line1','landmark','city','pincode')):
            return _offer(case, 'address', data)
        if data.get('line1') and data.get('landmark') and not pin:
            return _say(case, 6), None
        return _say(case, 7), None
    if day is not None or slot or state == 'collect_slot' or (state == 'confirm' and draft.get('kind') == 'reattempt') or re.search(r'\b(?:reschedule|reattempt|deliver again|new slot)\b', t, re.I):
        prior = draft.get('payload', {}) if state == 'confirm' and draft.get('kind') == 'reattempt' else draft if state == 'collect_slot' else {}
        if day is None and prior.get('date') and not NEG.search(t):
            day = date.fromisoformat(prior['date'])
        if not slot and not NEG.search(t):
            slot = prior.get('slot')
        valid = _valid_day(day, today)
        case.update(state='collect_slot', draft={**({'date': day.isoformat()} if valid else {}), **({'slot': slot} if slot else {})})
        if valid and slot:
            return _offer(case, 'reattempt', {'date': day.isoformat(), 'slot': slot, 'note': 'Confirmed by customer via chat'})
        return _ask_slot(case, today), None
    return _say(case, 15), None
