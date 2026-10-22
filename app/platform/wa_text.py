"""Arabic support for the WhatsApp assistant.

The customer's language is detected from what they type (Arabic script), kept
on their conversation, and applied at the one place every message passes
through on its way out (the send wrappers in routers/whatsapp.py). That keeps
the conversation logic in one language while every customer-facing message,
menu, button and list row is localised:

1. exact translations for the fixed messages and menus,
2. templates for messages that carry dynamic values (a trip reference, a
   price), the values themselves left untouched,
3. a glossary for the structured flight/hotel blocks.

Anything with no translation is sent in English rather than dropped or
guessed. Row titles and button labels respect WhatsApp's limits (24 / 20
characters); tests check every translated row.
"""
import re
from contextvars import ContextVar

_lang: ContextVar[str] = ContextVar("wa_lang", default="en")


def set_lang(lang: str) -> None:
    _lang.set("ar" if lang == "ar" else "en")


def get_lang() -> str:
    return _lang.get()


_ARABIC_RE = re.compile(r"[؀-ۿݐ-ݿ]")
_LATIN_RE = re.compile(r"[A-Za-z]")


def contains_arabic(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    if not letters:
        return False
    return sum(1 for c in letters if _ARABIC_RE.match(c)) / len(letters) >= 0.3


def detect(text: str, current: str = "en") -> str:
    """Arabic script switches to Arabic; a clearly English sentence (four or
    more Latin words) switches back; short replies keep the current language
    (a name, a code or 'ok' must not flip it)."""
    if contains_arabic(text):
        return "ar"
    if current == "ar" and len(_LATIN_RE.findall(text)) >= 12 and len(text.split()) >= 4:
        return "en"
    return current


EXACT: dict[str, str] = {
    # --- greeting menu
    "Hi! 👋 I'm your personal trip planner. I can find live flights and hotels, check the weather and build a day-by-day itinerary for you — what would you like to do?":
        "مرحباً! 👋 أنا مخطط رحلاتك الشخصي. أستطيع البحث عن رحلات طيران وفنادق مباشرة، ومعرفة حالة الطقس، وإعداد برنامج يومي لرحلتك — ماذا تود أن تفعل؟",
    "See options": "عرض الخيارات",
    "Plan a new trip": "خطط لرحلة جديدة", "Flights, hotels & a full day-by-day plan": "طيران وفنادق وبرنامج يومي كامل",
    "Edit an existing trip": "عدّل رحلة سابقة", "Pick up where you left off": "أكمل من حيث توقفت",
    "Book a flight": "احجز رحلة طيران", "Search and compare flight options": "ابحث وقارن خيارات الطيران",
    "Book a hotel": "احجز فندقاً", "Search and compare hotel options": "ابحث وقارن خيارات الفنادق",
    "Offers & packages": "العروض والباقات", "See our curated holiday deals": "اطّلع على أفضل عروض العطلات",
    "Request a proposal": "اطلب عرضاً مسعّراً", "Get a priced plan to review": "احصل على خطة بالأسعار لمراجعتها",
    "Talk to a person": "تحدّث مع موظف", "Skip the AI, chat with our team": "تخطَّ الذكاء الاصطناعي وتحدث مع فريقنا",
    # --- trip styles
    "What kind of trip are you planning? Pick a style and I'll tailor the plan to it.": "ما نوع الرحلة التي تخطط لها؟ اختر نمطاً وسأفصّل الخطة عليه.",
    "Trip styles": "أنماط الرحلات",
    "Honeymoon": "شهر العسل", "Romantic escapes for two": "رحلات رومانسية لشخصين",
    "Family vacation": "عطلة عائلية", "Kid-friendly, stress-free": "مناسبة للأطفال ومريحة",
    "Corporate tour": "رحلة شركات", "Company trips and retreats": "رحلات الشركات والمعسكرات",
    "Groups & organisations": "المجموعات والمؤسسات", "Schools, clubs and communities": "مدارس ونوادٍ ومجتمعات",
    "Solo adventure": "مغامرة فردية", "Travel your own way": "سافر بطريقتك",
    "Friends getaway": "رحلة أصدقاء", "Weekends away together": "عطلات نهاية أسبوع معاً",
    "Luxury escape": "رحلة فاخرة", "5-star stays and fine dining": "إقامة 5 نجوم ومطاعم راقية",
    "Adventure & nature": "مغامرة وطبيعة", "Hikes, wildlife, the outdoors": "مشي وحياة برية وطبيعة",
    "Something else": "شيء آخر", "Describe your own trip idea": "صف فكرة رحلتك",
    "Of course! Describe your trip in your own words — where, when, who's coming and any budget in mind.":
        "بالطبع! صف رحلتك بكلماتك — إلى أين، ومتى، ومن سيسافر، وأي ميزانية في بالك.",
    # --- itinerary review / booking offer / post-booking
    "What would you like to do with this itinerary?": "ماذا تود أن تفعل بهذا البرنامج؟", "Choose an option": "اختر خياراً",
    "Confirm this trip": "أكّد هذه الرحلة", "Lock in this flight, hotel and plan": "ثبّت هذه الرحلة والفندق والخطة",
    "Change flight": "غيّر الرحلة", "See different flight options": "شاهد خيارات طيران أخرى",
    "Change hotel": "غيّر الفندق", "See different hotel options": "شاهد خيارات فنادق أخرى",
    "Custom proposal": "عرض مخصص", "Have an agent tailor this for you": "دع موظفاً يفصّل لك العرض",
    "You're very welcome! 🙌 If you need anything else, just message me any time.": "على الرحب والسعة! 🙌 إن احتجت أي شيء آخر فراسلني في أي وقت.",
    "Change dates": "غيّر التواريخ", "Same trip, different dates": "نفس الرحلة بتواريخ مختلفة",
    "Change destination": "غيّر الوجهة", "Pick a different city or country": "اختر مدينة أو دولة أخرى",
    "Plan another trip": "خطط لرحلة أخرى", "Start a fresh plan": "ابدأ خطة جديدة",
    "Not interested": "غير مهتم", "No thanks, maybe another time": "لا شكراً، ربما في وقت آخر",
    "Ready to lock this in?": "هل أنت مستعد لتثبيت الحجز؟", "Book now": "احجز الآن", "Talk to an agent": "تحدّث مع موظف",
    "Anything else I can help you with?": "هل هناك شيء آخر يمكنني مساعدتك به؟", "I'm all set, thanks": "لا شيء، شكراً",
    "Skip this step": "تخطَّ هذه الخطوة", "I'll sort my own flight": "سأرتب رحلتي بنفسي", "I'll sort my own hotel": "سأرتب فندقي بنفسي",
    "Flights": "الرحلات", "Hotels": "الفنادق", "My trips": "رحلاتي",
    "Confirm & pay": "أكّد وادفع", "Edit details": "عدّل البيانات", "Cancel": "إلغاء",
    "Yes, that trip": "نعم، هذه الرحلة", "Choose another": "اختر أخرى",
    # --- flows
    "Of course — one of our travel agents will be with you shortly. 🙌": "بالطبع — سيكون أحد موظفي السفر معك قريباً. 🙌",
    "Of course — one of our travel agents will put together a custom proposal and be with you shortly.":
        "بالطبع — سيُعدّ أحد موظفي السفر عرضاً مخصصاً لك وسيتواصل معك قريباً.",
    "Perfect — one of our travel agents will reach out shortly to complete your booking and take payment.":
        "ممتاز — سيتواصل معك أحد موظفي السفر قريباً لإتمام الحجز واستلام الدفع.",
    "I couldn't work out a final price for this trip — let me connect you with an agent instead.":
        "لم أتمكن من تحديد السعر النهائي لهذه الرحلة — دعني أحوّلك إلى أحد الموظفين.",
    "Before I get started — what's your email? I'll send your itinerary there too (reply \"skip\" to continue without it).":
        "قبل أن أبدأ — ما بريدك الإلكتروني؟ سأرسل برنامج رحلتك إليه أيضاً (أرسل \"skip\" للمتابعة بدونه).",
    "I don't see a saved trip on this chat yet. Tell me about the trip you'd like to plan, or send a trip reference like TRP-7K42M if you have one.":
        "لا أرى رحلة محفوظة في هذه المحادثة بعد. أخبرني عن الرحلة التي تريد تخطيطها، أو أرسل رقم مرجع الرحلة مثل TRP-7K42M إن كان لديك.",
    "Here are your recent trips — pick the one you'd like to change. You can also type a trip reference like TRP-7K42M.":
        "هذه رحلاتك الأخيرة — اختر التي تريد تغييرها. يمكنك أيضاً كتابة رقم مرجع الرحلة مثل TRP-7K42M.",
    "I couldn't spot a trip reference in that — it looks like TRP-7K42M. Type *menu* and choose \"Edit an existing trip\" to pick from your trips, or tell me about a new trip.":
        "لم أجد رقم مرجع رحلة في رسالتك — شكله مثل TRP-7K42M. اكتب *menu* واختر \"عدّل رحلة سابقة\" لتختار من رحلاتك، أو أخبرني عن رحلة جديدة.",
    "I couldn't find that trip on this chat — mind double-checking the reference? Type *menu* to pick from your own trips, or tell me about a new one.":
        "لم أجد هذه الرحلة في هذه المحادثة — هل يمكنك التأكد من الرقم؟ اكتب *menu* لتختار من رحلاتك، أو أخبرني عن رحلة جديدة.",
    "Sorry, I couldn't download your voice note — could you try typing your message instead?":
        "عذراً، لم أتمكن من تنزيل رسالتك الصوتية — هل يمكنك كتابة رسالتك بدلاً من ذلك؟",
    "Sorry, I couldn't understand that voice note — could you try again, or type your message instead?":
        "عذراً، لم أتمكن من فهم الرسالة الصوتية — هل يمكنك المحاولة مرة أخرى أو كتابة رسالتك؟",
    "Great choice! Which destination are you thinking of? (Or just say \"anything\" to see what's trending right now.)":
        "اختيار رائع! أي وجهة تفكر بها؟ (أو قل \"أي وجهة\" لأريك ما هو رائج الآن.)",
    "We don't have any packages live right now — but I'd be happy to plan a custom trip for you instead. Just tell me where you'd like to go!":
        "لا توجد باقات متاحة حالياً — لكن يسعدني تخطيط رحلة مخصصة لك. فقط أخبرني إلى أين تود الذهاب!",
    "That menu is out of date — things have moved on since it was sent. Here's what you can do now:":
        "هذه القائمة قديمة — تغيّرت الأمور منذ إرسالها. هذا ما يمكنك فعله الآن:",
    "I don't have any saved versions yet — once I've put a plan together I'll keep a record of every change.":
        "ليس لدي نسخ محفوظة بعد — بعد إعداد الخطة سأحتفظ بسجل لكل تغيير.",
    "I can't find a saved itinerary PDF for your trip yet. Let me know if you'd like me to put the plan together again.":
        "لا أجد ملف PDF محفوظاً لبرنامج رحلتك بعد. أخبرني إن أردت أن أُعدّ الخطة من جديد.",
    "I couldn't send the PDF just now — please try again in a moment, or say *agent* and a travel agent will send it.":
        "لم أتمكن من إرسال الملف الآن — يرجى المحاولة بعد قليل، أو قل *agent* وسيرسله لك أحد الموظفين.",
    "That fare is no longer available — airlines change prices quickly. Let me find you fresh flight options. 🔄":
        "هذا السعر لم يعد متاحاً — شركات الطيران تغيّر أسعارها بسرعة. دعني أبحث لك عن خيارات جديدة. 🔄",
    "I can't confirm the live fare with the airline right now, so I won't take payment yet. Please try again in a few minutes, or reply *agent* and a travel agent will complete this with you.":
        "لا أستطيع تأكيد السعر المباشر مع شركة الطيران الآن، لذلك لن أستلم الدفع بعد. حاول بعد دقائق، أو أرسل *agent* وسيُكمل معك أحد الموظفين.",
    "I couldn't start checkout just now. Your trip is saved — please try again in a moment, or reply *agent*.":
        "لم أتمكن من بدء الدفع الآن. رحلتك محفوظة — حاول بعد قليل أو أرسل *agent*.",
    "That booking was left open for a while, so I've cleared the details for your privacy. Say *book it* whenever you're ready to start again.":
        "بقي هذا الحجز مفتوحاً لفترة، فمسحت البيانات حفاظاً على خصوصيتك. قل *احجز* عندما تكون مستعداً للبدء من جديد.",
    "I lost track of that booking — let's start it again. Say *book it* when you're ready.":
        "فقدت تتبّع هذا الحجز — لنبدأه من جديد. قل *احجز* عندما تكون مستعداً.",
    "No problem — I've cleared those details and nothing has been booked or charged. Type *menu* for options.":
        "لا مشكلة — مسحت تلك البيانات ولم يتم حجز أو خصم أي شيء. اكتب *menu* للخيارات.",
    "Shall I take payment with these details?": "هل أستلم الدفع بهذه البيانات؟",
    "I can't confirm the live fare with the airline right now, so I won't take payment yet. Reply *confirm* in a minute to try again, or *cancel*.":
        "لا أستطيع تأكيد السعر المباشر مع شركة الطيران الآن، لذلك لن أستلم الدفع بعد. أرسل *confirm* بعد دقيقة للمحاولة مرة أخرى، أو *cancel*.",
    "One of those details didn't pass the airline's checks, so let's go through them again.":
        "إحدى هذه البيانات لم تجتز فحوصات شركة الطيران، لنراجعها من جديد.",
    "Okay, let's go through them again.": "حسناً، لنراجعها من جديد.",
    "I couldn't start the payment just now. Your details are saved — reply *confirm* to try again.":
        "لم أتمكن من بدء الدفع الآن. بياناتك محفوظة — أرسل *confirm* للمحاولة مرة أخرى.",
    "I couldn't save your booking just now, so I haven't taken any payment. Reply *confirm* to try again.":
        "لم أتمكن من حفظ حجزك الآن، لذلك لم أستلم أي دفعة. أرسل *confirm* للمحاولة مرة أخرى.",
    "I can't send a payment link from here right now, so I've asked a travel agent to take payment and finish your booking.":
        "لا أستطيع إرسال رابط الدفع الآن، لذلك طلبت من أحد موظفي السفر استلام الدفع وإتمام حجزك.",
    "I couldn't finish setting up the payment, so I've asked a travel agent to complete this with you.":
        "لم أتمكن من إكمال إعداد الدفع، لذلك طلبت من أحد موظفي السفر إتمام ذلك معك.",
    "I need a travel agent to finish this booking with you — they'll be in touch shortly.":
        "أحتاج إلى أحد موظفي السفر لإتمام هذا الحجز معك — سيتواصل معك قريباً.",
    "I can't cancel, change or refund a booking myself, so I've passed this to a travel agent who can. They'll have your trip details and will be in touch shortly.":
        "لا أستطيع إلغاء الحجز أو تغييره أو استرداد مبلغه بنفسي، لذلك حوّلت الأمر إلى موظف يستطيع ذلك. سيطّلع على تفاصيل رحلتك ويتواصل معك قريباً.",
    "I'm sorry about the payment trouble. I've asked a travel agent to look into it right away — please don't pay again until they've confirmed.":
        "أعتذر عن مشكلة الدفع. طلبت من أحد الموظفين متابعتها فوراً — يرجى عدم الدفع مرة أخرى حتى يؤكدوا.",
    "I'm sorry — I keep running into trouble on my side. I've asked one of our travel agents to take over, and they'll have your whole conversation so you won't need to repeat anything. 🙏":
        "أعتذر — تواجهني مشكلة من جانبي. طلبت من أحد موظفي السفر تولّي المحادثة، وسيطّلع عليها كاملة فلن تحتاج إلى تكرار أي شيء. 🙏",
    "You're sending messages very quickly — give me a moment to catch up and I'll answer them in order. 🙏":
        "ترسل الرسائل بسرعة كبيرة — امنحني لحظة وسأجيبك بالترتيب. 🙏",
    "👋 Just checking in — still planning your trip? I'm here whenever you're ready, just send me a message and we'll pick up right where we left off.":
        "👋 أطمئن عليك — هل ما زلت تخطط لرحلتك؟ أنا هنا متى كنت مستعداً، أرسل لي رسالة وسنكمل من حيث توقفنا.",
    "Payment received — your trip is booked! ✅ We'll be in touch with your confirmation details shortly.":
        "تم استلام الدفعة — تم حجز رحلتك! ✅ سنتواصل معك قريباً بتفاصيل التأكيد.",
    "Before you go — on a scale of 1-5, how was your experience with us today? Just reply with a number (feel free to add a comment too)!":
        "قبل أن تغادر — من 1 إلى 5، كيف كانت تجربتك معنا اليوم؟ أرسل رقماً فقط (ويمكنك إضافة تعليق أيضاً)!",
    "Thanks so much for the feedback — it really helps us improve! 🙏": "شكراً جزيلاً على ملاحظاتك — تساعدنا كثيراً على التحسّن! 🙏",
    "Tap the button below to choose, or skip this step.": "اضغط الزر أدناه للاختيار، أو تخطَّ هذه الخطوة.",
    "Please check the passenger details — the airline needs them exactly right:": "يرجى مراجعة بيانات المسافرين — تحتاجها شركة الطيران بدقة تامة:",
    "This is for the flight only — your travel agent will confirm and quote the hotel separately.": "هذا للرحلة الجوية فقط — سيؤكد موظف السفر سعر الفندق ويرسله لك بشكل منفصل.",
    "Your travel agent will confirm the hotel rate with you.": "سيؤكد لك موظف السفر سعر الفندق.",
    "The hotel rate you were shown is no longer available — your travel agent will find you a replacement.": "سعر الفندق الذي عُرض عليك لم يعد متاحاً — سيجد لك موظف السفر بديلاً.",
    "I couldn't re-check the hotel rate just now — your travel agent will confirm it.": "لم أتمكن من إعادة التحقق من سعر الفندق الآن — سيؤكده لك موظف السفر.",
    "Your trip plan is ready! ✈️": "خطة رحلتك جاهزة! ✈️",
    "I've attached your itinerary PDF above with your flight, hotel and day-by-day plan.": "أرفقت لك ملف PDF أعلاه يضم رحلتك والفندق والبرنامج اليومي.",
    "I couldn't attach the PDF just now — your agent can send it to you, or ask me again in a moment.": "لم أتمكن من إرفاق الملف الآن — يمكن لموظفك إرساله لك، أو اطلبه مني بعد قليل.",
    "I didn't catch that — could you send it again?": "لم أفهم ذلك — هل يمكنك إرساله مرة أخرى؟",
    "That doesn't look like a date. Please use DD/MM/YYYY, for example 28/03/1990.": "لا يبدو هذا تاريخاً. يرجى استخدام يوم/شهر/سنة، مثل 28/03/1990.",
    "Choose a valid title.": "اختر لقباً صحيحاً.",
    "Gender must be M or F.": "الجنس يجب أن يكون M أو F.",
    "Names may only contain letters, spaces, hyphens and apostrophes.": "الأسماء تقبل الحروف والمسافات والشرطات فقط.",
    "Please type the name with English letters, exactly as it is spelled on the passport.": "يرجى كتابة الاسم بالأحرف الإنجليزية كما هو مكتوب في جواز السفر تماماً.",
    "Enter a valid date of birth.": "أدخل تاريخ ميلاد صحيحاً.",
    "Passport must not be expired.": "يجب ألا يكون جواز السفر منتهي الصلاحية.",
    "Enter a valid passport number.": "أدخل رقم جواز سفر صحيحاً.",
    "Enter a valid email address.": "أدخل بريداً إلكترونياً صحيحاً.",
    "Please send the 2-letter country code, for example AE, PK or GB.": "يرجى إرسال رمز الدولة المكوّن من حرفين، مثل AE أو PK أو GB.",
    "That doesn't look right — could you check it and send it again?": "لا يبدو هذا صحيحاً — هل يمكنك التحقق منه وإرساله مرة أخرى؟",
    "Tell me if you'd like to go back to an earlier version and I'll bring in an agent to help.": "أخبرني إن أردت العودة إلى نسخة سابقة وسأستعين بموظف لمساعدتك.",
}

EXACT.update({
    "Thanks for your message! Our automated assistant isn't available right now, so a travel agent will reply to you personally.":
        "شكراً على رسالتك! المساعد الآلي غير متاح حالياً، وسيرد عليك أحد موظفي السفر شخصياً.",
    "Thanks — this trip is already booked, so I've passed your question to a travel agent who can help with baggage, seats, changes and anything else. They'll be in touch shortly.":
        "شكراً — هذه الرحلة محجوزة بالفعل، لذا أحلت سؤالك إلى موظف سفر يمكنه المساعدة في الأمتعة والمقاعد والتغييرات وأي شيء آخر. سيتواصل معك قريباً.",
    "Understood — I won't send you any follow-up messages. You can still message me any time to plan or change a trip. 🙂":
        "حسناً — لن أرسل لك أي رسائل متابعة. يمكنك مراسلتي في أي وقت لتخطيط رحلة أو تعديلها. 🙂",
    "Goodbye! 👋 Message me any time and we'll pick up where we left off.":
        "مع السلامة! 👋 راسلني في أي وقت وسنكمل من حيث توقفنا.",
    "No problem — take your time. 😊 Message me whenever you're ready.":
        "لا مشكلة — خذ وقتك. 😊 راسلني متى كنت جاهزاً.",
    "I'm here! 👋 Tap *See options* above, or just tell me where you'd like to go.":
        "أنا هنا! 👋 اضغط على *عرض الخيارات* أعلاه، أو أخبرني فقط إلى أين تود الذهاب.",
    "You're welcome! 😊 Whenever you're ready, tell me what to change, reply *book* to continue, or type *menu*.":
        "على الرحب والسعة! 😊 عندما تكون جاهزاً، أخبرني بما تريد تغييره، أو أرسل *احجز* للمتابعة، أو اكتب *القائمة*.",
})

# Dynamic messages: (English pattern with captured values, Arabic with {1}, {2}…).
_TEMPLATES: list[tuple[re.Pattern, str]] = [(re.compile(p, re.S), a) for p, a in [
    (r"^Lovely — a (.+?) trip! ✨ Tell me where you'd like to go, roughly when, and how many of you are travelling\. Not sure yet\? Reply \*surprise me\* and I'll suggest a plan\.$",
     "رائع — رحلة {1}! ✨ أخبرني إلى أين تود الذهاب وتقريباً متى وكم عدد المسافرين. غير متأكد بعد؟ أرسل *فاجئني* وسأقترح لك خطة."),
    (r"^Found it — (.+?): (.+)\.$", "وجدتها — {1}: {2}."),
    (r"^Goodbye! 👋 Your trip (.+?) is saved — message me any time and we'll pick up where we left off\.$",
     "مع السلامة! 👋 رحلتك {1} محفوظة — راسلني في أي وقت وسنكمل من حيث توقفنا."),
    (r"^No problem — take your time\. 😊 Your trip (.+?) stays saved; message me whenever you're ready\.$",
     "لا مشكلة — خذ وقتك. 😊 رحلتك {1} تبقى محفوظة؛ راسلني متى كنت جاهزاً."),
    (r"^You're welcome! 😊 Your trip reference (.+?) is saved\. Whenever you're ready, tell me what to change, reply \*book\* to continue, or type \*menu\*\.$",
     "على الرحب والسعة! 😊 رقم رحلتك {1} محفوظ. عندما تكون جاهزاً، أخبرني بما تريد تغييره، أو أرسل *احجز* للمتابعة، أو اكتب *القائمة*."),
    (r"^This is version (\d+) — last change: (.+)\.$", "هذه النسخة {1} — آخر تغيير: {2}."),
    (r"^This is version (\d+)\.$", "هذه النسخة {1}."),
    (r"^Earlier: (.+)$", "سابقاً: {1}"),
    (r"^I've loaded this trip, so anything you tell me now changes it — new dates, a different hotel or flight, extra days — and I'll keep a record of what changed\.$",
     "حمّلت هذه الرحلة، لذا أي شيء تخبرني به الآن سيغيّرها — تواريخ جديدة أو فندق أو رحلة مختلفة أو أيام إضافية — وسأحتفظ بسجل لما تغيّر."),
    (r"^Just tell me what you'd like to change — new dates, a different hotel, extra days, anything — and I'll take it from there\.$",
     "فقط أخبرني بما تريد تغييره — تواريخ جديدة أو فندق مختلف أو أيام إضافية أو أي شيء — وسأتولى الباقي."),
    (r"^Trip reference: \*(.+?)\* \(keep this to find your trip later\)$", "مرجع الرحلة: *{1}* (احتفظ به لتجد رحلتك لاحقاً)"),
    (r"^You can also open it here:$", "يمكنك أيضاً فتحه هنا:"),
    (r"^Here's your itinerary again:$", "هذا برنامج رحلتك مرة أخرى:"),
    (r"^Here's the history of your trip (.*):$", "هذا سجل رحلتك {1}:"),
    (r"^The airline's fare has changed from (.+?) to (.+?)\. Reply \*book\* to continue at the new price, or \*agent\* to talk it over with a travel agent\.$",
     "تغيّر سعر شركة الطيران من {1} إلى {2}. أرسل *احجز* للمتابعة بالسعر الجديد، أو *agent* للتحدث مع موظف."),
    (r"^The airline's fare changed: your total is now (.+?) \(was (.+?)\)\. Shall I continue at the new price\?$",
     "تغيّر سعر شركة الطيران: إجماليك الآن {1} (كان {2}). هل أتابع بالسعر الجديد؟"),
    (r"^Here's your total for (.+?): \*(.+?)\*$", "إجمالي رحلتك إلى {1}: *{2}*"),
    (r"^Pay securely by card to confirm: (.+)$", "ادفع بأمان بالبطاقة للتأكيد: {1}"),
    (r"^This is a payment link only — nothing is booked until payment goes through\.$", "هذا رابط دفع فقط — لا يتم حجز أي شيء حتى تتم عملية الدفع."),
    (r"^Great — your (.+?) itinerary is locked in as your plan\. Nothing is booked or charged yet\.$",
     "رائع — تم اعتماد برنامج {1} كخطتك. لم يتم حجز أو خصم أي شيء بعد."),
    (r"^Heads up: the hotel's rate is now (.+)\.$", "تنبيه: سعر الفندق الآن {1}."),
    (r"^Let's book your flight! ✈️ I need details for (the traveller|all (\d+) travellers), exactly as they appear on the passport\. Your details are encrypted and used only for this booking\. Type \*cancel\* at any time to stop\.$",
     "لنحجز رحلتك! ✈️ أحتاج إلى بيانات {1}، تماماً كما تظهر في جواز السفر. بياناتك مشفّرة وتُستخدم لهذا الحجز فقط. اكتب *cancel* في أي وقت للإيقاف."),
    (r"^Thank you! Your total is \*(.+?)\* for the flight\.$", "شكراً لك! إجماليك *{1}* للرحلة."),
    (r"^Pay securely by card here: (.+)$", "ادفع بأمان بالبطاقة هنا: {1}"),
    (r"^As soon as the payment goes through I'll issue the tickets and send you your booking reference\. Nothing is booked or charged until then\. Your travel agent will follow up about the hotel separately\.$",
     "بمجرد إتمام الدفع سأصدر التذاكر وأرسل لك رقم الحجز. لا يتم حجز أو خصم أي شيء قبل ذلك. وسيتابع معك موظف السفر بشأن الفندق بشكل منفصل."),
    (r"^Payment received — your flight is booked! ✅ Booking reference: (.+)$", "تم استلام الدفعة — تم حجز رحلتك! ✅ رقم الحجز: {1}"),
    (r"^Total to pay: \*(.+?)\* \(flight, including the agency's service fee\)$", "المبلغ المطلوب: *{1}* (الرحلة شاملة رسوم خدمة الوكالة)"),
    (r"^Ticket email: (.+)$", "بريد التذكرة: {1}"),
    (r"^Your recent trips:$", "رحلاتك الأخيرة:"),
    (r"^Reply with a trip reference\.$", "أرسل رقم مرجع الرحلة."),
    (r"^Your itinerary$", "برنامج رحلتك"),
    (r"^You have more than one trip with me\. I'll make this change to your \*(.+?)\* trip \((.+?)\) — is that the one\?$",
     "لديك أكثر من رحلة معي. سأجري هذا التغيير على رحلتك إلى *{1}* ({2}) — هل هذه هي المقصودة؟"),
]]

# Whole-phrase substitutions inside structured blocks (flight/hotel options, trip
# summaries). Longest phrases first so "total for all travellers" wins over "total".
_GLOSSARY: list[tuple[str, str]] = sorted({
    "✈️ *Flight options*": "✈️ *خيارات الرحلات الجوية*", "🏨 *Hotel options*": "🏨 *خيارات الفنادق*",
    "total for all travellers": "الإجمالي لجميع المسافرين", "These are sample options for now — live prices appear once the live provider is connected.":
        "هذه خيارات تجريبية حالياً — تظهر الأسعار المباشرة عند ربط المزوّد المباشر.",
    "Tap the button below to choose, or skip this step.": "اضغط الزر أدناه للاختيار، أو تخطَّ هذه الخطوة.",
    "Bags included:": "الأمتعة المشمولة:", "Non-stop": "بدون توقف", "non-refundable": "غير قابلة للاسترداد", "refundable": "قابلة للاسترداد",
    "changes allowed": "يسمح بالتعديل", "Fare:": "التعرفة:", "Out:": "الذهاب:", "Back:": "العودة:",
    "checked": "مسجّلة", "carry-on": "يد", " · Premium Economy": " · اقتصادية مميزة", " · Economy": " · اقتصادية",
    " · Business": " · رجال الأعمال", " · First": " · الأولى",
    "Cheapest": "الأرخص", "Fastest": "الأسرع", "Top rated": "الأعلى تقييماً",
    "Guest score": "تقييم النزلاء", " reviews)": " تقييم)", "for the stay": "للإقامة",
    "in progress": "قيد التنفيذ", " · ready": " · جاهزة", "Hotel:": "الفندق:", "Flight:": "الرحلة:", "Version:": "النسخة:",
    " · Standard": " · عادية", " · Deluxe": " · ديلوكس", " · Suite": " · جناح",
}.items(), key=lambda kv: -len(kv[0]))

_STOP_RE = re.compile(r"\b(\d+) stops?( via)?\b")
_ALL_TRAVELLERS_RE = re.compile(r"\ball (\d+) travellers\b")


def _gloss(text: str) -> str:
    out = text
    for en, ar in _GLOSSARY:
        if en in out:
            out = out.replace(en, ar)
    out = _ALL_TRAVELLERS_RE.sub(lambda m: f"جميع المسافرين ({m.group(1)})", out)
    out = out.replace("the traveller", "المسافر")
    return _STOP_RE.sub(lambda m: f"{m.group(1)} توقف" + (" عبر" if m.group(2) else ""), out)


def _lookup(text: str) -> str | None:
    if text in EXACT:
        return EXACT[text]
    low = text.lower()
    for en, ar in EXACT.items():
        if en.lower() == low:
            return ar
    return None


def _line(line: str) -> str:
    hit = _lookup(line)
    if hit:
        return hit
    for pattern, ar in _TEMPLATES:
        m = pattern.match(line)
        if m:
            groups = [(_lookup(g) or _gloss(g)) if g is not None else "" for g in m.groups()]
            out = ar
            for i, g in enumerate(groups, start=1):
                out = out.replace("{%d}" % i, g or "")
            return out
    return _gloss(line)


def localize(text: str | None, lang: str | None = None) -> str | None:
    """Arabic for `text` when the conversation is Arabic, else unchanged."""
    if text is None or (lang or get_lang()) != "ar":
        return text
    whole = _lookup(text)
    if whole:
        return whole
    return "\n".join(_line(line) if line.strip() else line for line in text.split("\n"))


def localize_rows(rows: list[tuple[str, str, str]], lang: str | None = None) -> list[tuple[str, str, str]]:
    if (lang or get_lang()) != "ar":
        return rows
    return [(rid, (localize(title, "ar") or title)[:24], (localize(desc, "ar") or desc)[:72]) for rid, title, desc in rows]


def localize_buttons(buttons: list[tuple[str, str]], lang: str | None = None) -> list[tuple[str, str]]:
    if (lang or get_lang()) != "ar":
        return buttons
    return [(bid, (localize(title, "ar") or title)[:20]) for bid, title in buttons]
