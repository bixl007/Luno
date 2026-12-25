// The numbers and dates in a text, and whether a page has them, however either is written. Pure.

type Day = { d?: number; m: number; y?: number };
/** A date in an answer; several readings when it can be read in more than one way, such as 03/04/2026. */
type DateFigure = { type: "date"; readings: Day[] };
/** A value, and how much the last digit written stands for: 1.5 million has a step of 100,000. */
type Amount = { value: number; step: number };
type NumberFigure = {
  type: "number";
  /** What it can mean. */
  readings: Amount[];
  /** The same in other units, which proves nothing but leaves a doubt. */
  doubtful: Amount[];
  /** Written like an approximation. */
  hedged: boolean;
  percent: boolean;
  isDuration: boolean;
  /** The kind of unit or money it is given in, a key of UNITS. */
  unit?: string;
  /** What the rest of the sentence says it may be worked out from. */
  sentence: { multipliers: number[]; amounts: number[]; compares: boolean };
  /** Too often counted, converted or part of a name to call it missing. */
  lenient: boolean;
};
type YearFigure = { type: "year"; year: number };
type VersionFigure = { type: "version"; text: string };
export type Figure = DateFigure | NumberFigure | YearFigure | VersionFigure;

export type Page = {
  text: string;
  numbers: number[];
  /** Numbers that are not years, and those written as percentages: what an approximation is compared with. */
  amounts: number[];
  percents: number[];
  years: Set<number>;
  months: Set<number>;
  dates: Day[];
  /** The numbers of each line or sentence, in order. */
  lines: number[][];
  /** All digits, without what separates them: phone numbers are grouped in many ways. */
  digits: string;
  /** Says when something happens without a date ("tomorrow", "on Sunday"), or without a year ("last season"). */
  relativeDay: boolean;
  relativeYear: boolean;
  english: boolean;
};

/** The same text with the digits 0 to 9 and one form for each character. */
function normalize(text: string): string {
  return text
    .replace(/[²³¹⁰⁴-⁹₀-₉]/g, " ")
    .replace(/(\d?) ?([¼½¾])/g, (_, whole, part) => `${whole || 0}${{ "¼": ".25", "½": ".5", "¾": ".75" }[part as string]}`)
    .normalize("NFKC")
    .replace(/[^\P{Nd}0-9]/gu, (digit) => {
      // Digits come in runs of ten, from zero to nine.
      const code = digit.codePointAt(0)!;
      let before = 0;
      while (/\p{Nd}/u.test(String.fromCodePoint(code - before - 1))) before++;
      return String(before % 10);
    })
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/٪/g, "%");
}

// ---- Numbers

const NUMBER = /\d{1,3}(?:[ ']\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,'’]\d+)*/g;
/** Words that multiply a number, by what they stand for, in the languages people ask in. */
const SCALES = new Map(
  (
    [
      [100, "hundred"],
      [1e3, "k thousand thousands हज़ार हजार হাজার mil mila tausend mille tys тыс тысяч ألف bin ribu"],
      [1e4, "万 萬 만"],
      [1e5, "lakh lakhs lac lacs लाख লাখ લાખ லட்சம் లక్ష లక్షల"],
      [1e6, "m million millions mn mln mio millones millón milhões milhão milioni milione millionen miljoen milyon juta млн миллион миллионов миллиона مليون"],
      [1e7, "crore crores cr करोड़ कोटी কোটি કરોડ கோடி కోట్ల"],
      [1e8, "億 亿 억"],
      [1e9, "b billion billions bn bilhões miliardi miliardo milliarden milliarde milliard milliards mrd md mld miljard milyar miliar млрд миллиард миллиардов миллиарда مليار"],
      [1e12, "t trillion trillions tn trn 兆 조"],
    ] as [number, string][]
  ).flatMap(([scale, words]) => words.split(" ").map((word) => [word.normalize("NFKC"), scale] as const))
);

/** What a number is multiplied by, read from the text after it ("5 lakh crore"): 1 if by nothing. */
function scaleOf(after: string): { scale: number; letter: boolean } {
  let scale = 1;
  let letter = false;
  for (let rest = after; ; ) {
    const word = /^[ -]?([万萬만億亿억兆조]|[\p{L}\p{M}]{1,12}(?![\p{L}\p{M}]))/u.exec(rest);
    const next = word && SCALES.get(word[1].toLowerCase());
    if (!next || (word[1].length === 1 && /[a-z]/i.test(word[1]) && /^[ -]/.test(word[0]))) return { scale, letter };
    scale *= next;
    letter ||= /^[a-z]$/i.test(word[1]);
    rest = rest.slice(word[0].length);
  }
}

/** The scale of the second number of a range, which is also the first one's: "5 to 6 million". */
function rangeScale(after: string): number {
  const second = /^ ?(?:-|–|—|to|and) ?[$€£₹]?\d[\d.,]*/.exec(after);
  return second ? scaleOf(after.slice(second[0].length)).scale : 1;
}

/** What a written number can mean: "1.099" is a price in Germany and a decimal elsewhere. Nothing for "26.1.0" or "1,5,7". */
function readNumber(written: string): { value: number; step: number }[] {
  const text = written.replace(/[ '’]/g, "");
  const marks = text.match(/[.,]/g) ?? [];
  const whole = { value: Number(text.replace(/[.,]/g, "")), step: 1 };
  if (!marks.length) return [whole];
  const at = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  const fraction = text.slice(at + 1);
  const decimal = { value: Number(`${text.slice(0, at).replace(/[.,]/g, "")}.${fraction}`), step: 10 ** -fraction.length };
  if (new Set(marks).size === 2) return marks.filter((mark) => mark === text[at]).length === 1 ? [decimal] : [];
  if (marks.length > 1) return /^\d{1,3}(?:[.,]\d{2,3})*[.,]\d{3}$/.test(text) ? [whole] : [];
  return /^[1-9]\d{0,2}[.,]\d{3}$/.test(text) ? [whole, decimal] : [decimal];
}

const isYear = (written: string) => /^(?:19|20)\d\d$/.test(written);
const PERCENT = /^ ?(?:%|per ?cent\b|percent|pct\b|प्रतिशत)/i;
const CURRENCY = /(?:[$€£¥₹₩₽]|(?<!\p{L})(?:rs\.?|inr|usd|eur|gbp)) ?$/iu;

/** Units and money, to notice an answer that converted a figure. The first pattern is for the text around the figure. */
const UNITS: Record<string, { family: string; written: RegExp }> = {
  km: { family: "length", written: /km\b|kms\b|kilomet/i },
  mile: { family: "length", written: /mi\b|miles?\b/i },
  metre: { family: "length", written: /m\b|met(?:er|re)s?\b/i },
  foot: { family: "length", written: /ft\b|feet\b|foot\b/i },
  cm: { family: "length", written: /cm\b|centimet/i },
  mm: { family: "length", written: /mm\b|millimet/i },
  inch: { family: "length", written: /in\b|inch|["″”]/i },
  kg: { family: "weight", written: /kgs?\b|kilogram|kilos?\b/i },
  gram: { family: "weight", written: /g\b|gm\b|grams?\b/i },
  tonne: { family: "weight", written: /tonnes?\b|tons?\b/i },
  pound: { family: "weight", written: /lbs?\b|pounds?\b/i },
  ounce: { family: "weight", written: /oz\b|ounces?\b/i },
  celsius: { family: "heat", written: /° ?C\b|℃|degrees? C/i },
  fahrenheit: { family: "heat", written: /° ?F\b|℉|degrees? F/i },
  litre: { family: "volume", written: /l\b|lit(?:er|re)s?\b/i },
  gallon: { family: "volume", written: /gal(?:lon)?s?\b/i },
  dollar: { family: "money", written: /\$|usd\b|dollars?\b/i },
  euro: { family: "money", written: /€|eur\b|euros?\b/i },
  sterling: { family: "money", written: /£|gbp\b/i },
  rupee: { family: "money", written: /₹|rs\b\.?|inr\b|rupees?\b/i },
  yen: { family: "money", written: /¥|jpy\b|yen\b|円/i },
};
const unitAt = (after: string) => Object.keys(UNITS).find((unit) => new RegExp(`^[ -]?(?:${UNITS[unit].written.source})`, "i").test(after));
const moneyBefore = (before: string) => Object.keys(UNITS).find((unit) => UNITS[unit].family === "money" && new RegExp(`(?:${UNITS[unit].written.source}) ?$`, "i").test(before.slice(-8)));
/** Written with or right after a number, or as a sign. */
const hasUnit = (unit: string, text: string) =>
  UNITS[unit].family === "money" ? UNITS[unit].written.test(text) : new RegExp(`(?:\\d|\\b(?:hundred|thousand|million|billion))[ -]?(?:${UNITS[unit].written.source})`, "i").test(text);

// ---- Numbers in words, in English

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth".split(" ");
const WORDS = new Map<string, number>([
  ...ONES.map((word, i) => [word, i] as const),
  ...ORDINALS.map((word, i) => [word, i + 1] as const),
  ...TENS.flatMap((word, i) => [[word, 20 + 10 * i], [word.replace(/y$/, "ieth"), 20 + 10 * i]] as const),
]);
const AMOUNTS: Record<string, number[]> = { half: [0.5, 50], quarter: [0.25, 25, 4], quarters: [75], thirds: [66, 67], dozen: [12], couple: [2], twice: [2], double: [2], doubled: [2], triple: [3], tripled: [3], decade: [10], century: [100] };

function numbersInWords(text: string): number[] {
  const found: number[] = [];
  let total = 0;
  let current: number | null = null;
  let afterDigits = false;
  const flush = () => {
    if (current !== null) found.push(total + current);
    total = 0;
    current = null;
  };
  for (const [word] of text.toLowerCase().matchAll(/[a-z]+|\d+|[^\sa-z\d-]/g)) {
    const value = WORDS.get(word);
    const scale = word.length > 3 ? SCALES.get(word) : undefined;
    if (value !== undefined) {
      const joins: boolean = current !== null && current > 0 && (value < 10 ? current % 10 === 0 && current !== 10 : current % 100 === 0);
      if (!joins && !(current === 0 && total)) flush();
      current = (current ?? 0) + value;
    } else if (word === "hundred" && !afterDigits) current = (current || 1) * 100;
    else if (scale && !afterDigits) {
      total += (current || 1) * scale;
      current = 0;
    } else if (word !== "and" || current === null) {
      flush();
      found.push(...(Object.hasOwn(AMOUNTS, word) ? AMOUNTS[word] : []));
    }
    afterDigits = /^\d/.test(word);
  }
  flush();
  return found;
}

// ---- Dates

/** Month names of the languages people ask in, as they are written in a date. */
const MONTHS = new Map<string, number>([["sept", 9]]);
for (const locale of ["en", "hi", "bn", "mr", "ta", "te", "gu", "es", "fr", "de", "it", "pt", "nl", "sv", "pl", "ru", "uk", "tr", "id", "ar"]) {
  for (const month of locale === "en" ? (["long", "short"] as const) : (["long"] as const)) {
    const format = new Intl.DateTimeFormat(locale, { day: "numeric", month, timeZone: "UTC" });
    for (let m = 1; m <= 12; m++) {
      const name = format.formatToParts(Date.UTC(2026, m - 1, 5)).find((part) => part.type === "month")!.value;
      const key = name.normalize("NFKC").toLowerCase().replace(/\.$/, "");
      if (/^[\p{L}\p{M}]{3,}$/u.test(key) && !MONTHS.has(key)) MONTHS.set(key, m);
    }
  }
}

const WORD = String.raw`(?<![\p{L}\p{M}])([\p{L}\p{M}]{3,12})\.?`;
const NTH = "(?:st|nd|rd|th|\\.|º)?";
const YEAR = String.raw`((?:19|20)\d\d)(?!\d)`;
const DAY_MONTH = new RegExp(String.raw`(?<![\d.,:/-])(\d{1,2})${NTH}(?: ?(-|–|—|to|and|&|,) ?(\d{1,2})${NTH})?[ -]{1,2}(?:of |de )?${WORD}(?:,?[ -]{0,2}(?:de )?${YEAR})?`, "gu");
const MONTH_DAY = new RegExp(String.raw`${WORD} (\d{1,2})(?:st|nd|rd|th)?(?!\d|[.:]\d| ?(?:%|[ap]\.?m\b))(?: ?(-|–|—|to|and|&) ?(\d{1,2})(?:st|nd|rd|th)?(?![\d:]))?(?:,? ${YEAR})?`, "gu");
const MONTH_YEAR = new RegExp(String.raw`${WORD},? (?:de |of )?${YEAR}`, "gu");
const ISO = /(?<!\d)((?:19|20)\d\d)([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g;
const SLASHED = /(?<![\d.,/-])(\d{1,2})(?:([-/])(\d{1,2})\2((?:19|20)?\d\d)|\.(\d{1,2})\.((?:19|20)\d\d))(?![/-]?\d)/g;
const EASTERN = /(?:((?:19|20)\d\d) ?[年년] ?)?(?<!\d)(\d{1,2}) ?[月월](?: ?(\d{1,2}) ?[日일号])?/g;
/** Day and month without a year, which only a page is trusted to mean as a date. */
const SHORT = /(?<![\d/.-])(\d{1,2})(?:\/(\d{1,2})(?![\d/.-])|\.(\d{1,2})\.(?!\d))/g;

type FoundDate = { start: number; end: number; days: Day[][] };
const isDay = ({ d, m }: Day) => m >= 1 && m <= 12 && (d === undefined || (d >= 1 && d <= 31));

/** The dates in a normalized text. `days` holds one entry for each day named, with its possible readings. */
function datesIn(text: string): FoundDate[] {
  const found: FoundDate[] = [];
  const add = (match: RegExpExecArray, ...days: Day[][]) => {
    const valid = days.map((readings) => readings.filter(isDay)).filter((readings) => readings.length);
    if (valid.length) found.push({ start: match.index, end: match.index + match[0].length, days: valid });
  };
  const monthOf = (word: string, year?: string) => (!year && /^(?:may|march|august)$/.test(word) ? undefined : MONTHS.get(word.toLowerCase()));
  const span = (first: number, joint: string | undefined, last: string | undefined, m: number, y?: number): Day[][] => {
    const days = [first];
    if (last) for (let d = /^(?:and|&|,)$/.test(joint!) ? Number(last) : first + 1; d <= Math.min(31, Number(last)); d++) days.push(d);
    return days.map((d) => [{ d, m, y }]);
  };

  for (const match of text.matchAll(DAY_MONTH)) {
    const m = monthOf(match[4], match[5]);
    if (m) add(match, ...span(Number(match[1]), match[2], match[3], m, match[5] ? Number(match[5]) : undefined));
  }
  for (const match of text.matchAll(MONTH_DAY)) {
    const m = monthOf(match[1], match[5]);
    if (m) add(match, ...span(Number(match[2]), match[3], match[4], m, match[5] ? Number(match[5]) : undefined));
  }
  for (const match of text.matchAll(MONTH_YEAR)) {
    const m = monthOf(match[1], match[2]);
    if (m) add(match, [{ m, y: Number(match[2]) }]);
  }
  for (const match of text.matchAll(ISO)) add(match, [{ y: Number(match[1]), m: Number(match[3]), d: Number(match[4]) }]);
  for (const match of text.matchAll(SLASHED)) {
    const [a, b, y] = [match[1], match[3] ?? match[5], match[4] ?? match[6]].map(Number);
    const year = y < 100 ? 2000 + y : y;
    add(match, [{ d: a, m: b, y: year }, { d: b, m: a, y: year }]);
  }
  for (const match of text.matchAll(EASTERN)) add(match, [{ m: Number(match[2]), ...(match[1] ? { y: Number(match[1]) } : {}), ...(match[3] ? { d: Number(match[3]) } : {}) }]);
  return found;
}

/** Years written short, such as 2026-27 or 2036–39, but not the month in 2009-12. */
const YEARS = /(?<!\d)((?:19|20)\d\d) ?([-–/]) ?(\d\d)(?![\d%]|[-/.]\d)/g;
const yearsIn = (text: string) =>
  [...text.matchAll(YEARS)].flatMap((match) => {
    const [first, last] = [Number(match[1]), Number(match[3])];
    const isRange = (first + 1) % 100 === last || (last > first % 100 && (last > 12 || match[2] === "–"));
    return isRange ? [{ start: match.index, end: match.index + match[0].length, first, last: last + 100 * Math.floor((first + 1) / 100) }] : [];
  });

// ---- A page

const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const RELATIVE_YEAR = /\b(?:(?:this|last|next|past|coming) (?:year|season|spring|summer|autumn|fall|winter)|years? ago)\b/i;
const RELATIVE_DAY = new RegExp(
  String.raw`\b(?:today|tonight|tomorrow|yesterday|(?:minute|min|hour|hr|day|week|month)s? ago|(?:this|last|next|past|coming) (?:week|weekend|month|${WEEKDAY}))\b|\b${WEEKDAY}\b(?!,? (?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))`,
  "i"
);
/** A table's note such as "in millions of dollars" or "(₹ crore)". */
const TABLE_SCALE = /(?:\bin|[$€£₹]|\brs\.?) ?(?:us ?)?(?:[$€£₹]|rs\.?|usd|inr|eur)? ?(thousands?|millions?|billions?|lakhs?|crores?|mn|bn|cr)\b/gi;

/** Small words of languages whose number words are not read here. One alone can be a name in English. */
const FOREIGN = /\b(?:der|die|das|und|ist|im|mit|von|le|la|les|et|du|des|une|en|est|el|los|las|del|por|para|que|y|una|il|di|che|um|uma|em|com|het|een|van|och|att|jest|dla|na|ve|bir|yang|dan)\b/gi;
const isEnglish = (text: string) => /\b(?:the|and|of)\b/i.test(text) || (!/[^\p{Script=Latin}\P{L}]/u.test(text) && (text.match(FOREIGN) ?? []).length < 2);
/** "3-1/4" and "1/2". */
const FRACTION = /(?<![\d/])(?:(\d+) ?[-+ ] ?)?(\d)[/\u2044](\d)(?![\d/])/g;

/** Reads the numbers and dates of a page once, for any number of answers' figures. */
export function readPage(raw: string): Page {
  const text = normalize(raw);
  const page: Page = {
    text, numbers: numbersInWords(text), amounts: [], percents: [], years: new Set(), months: new Set(), dates: datesIn(text).flatMap(({ days }) => days.flat()),
    digits: text.replace(/(?<=\d)[ ().,'-]{1,3}(?=\d)/g, ""),
    lines: [],
    relativeDay: RELATIVE_DAY.test(text),
    relativeYear: RELATIVE_YEAR.test(text),
    english: isEnglish(text),
  };
  page.amounts.push(...page.numbers);
  if (/\bhalf\b/i.test(text)) page.percents.push(50);
  if (/\bquarter\b/i.test(text)) page.percents.push(25);
  const tableScales = new Set([...text.matchAll(TABLE_SCALE)].map(([, word]) => SCALES.get(word.toLowerCase()) ?? 1));

  const breaks = [...text.matchAll(/\n|[.!?;] /g)].map((match) => match.index);
  for (const [, whole = "0", top, bottom] of text.matchAll(FRACTION)) if (bottom !== "0") page.numbers.push(Number(top) / Number(bottom), Number(whole) + Number(top) / Number(bottom));

  let line = -1; // the number of breaks before the figure
  for (const match of text.matchAll(NUMBER)) {
    const written = match[0];
    const after = text.slice(match.index + written.length, match.index + written.length + 40);
    if (line < 0 || breaks[line] < match.index) {
      line = Math.max(line, 0);
      while (breaks[line] < match.index) line++;
      page.lines.push([]);
    }
    const { scale, letter } = scaleOf(after);
    let values = readNumber(written).map(({ value }) => value);
    if (!values.length) {
      const parts = written.split(/[.,'’]/);
      values = [...parts.map(Number), Number(`${parts[0]}.${parts[1]}`)];
    }
    // "in 14 500 people" can be two numbers.
    if (written.includes(" ")) values.push(...written.split(" ").map((part) => Number(part.replace(",", "."))));
    const scaled = scale > 1 ? values.map((value) => value * scale) : [rangeScale(after), ...tableScales].filter((s) => s > 1).flatMap((s) => values.map((value) => value * s));
    const all = [...scaled, ...(scale > 1 && !letter ? [] : values)];
    page.numbers.push(...all);
    page.lines.at(-1)!.push(all[0]);
    if (isYear(written)) page.years.add(Number(written));
    else page.amounts.push(...all);
    if (PERCENT.test(after)) page.percents.push(...values);
  }
  for (const { last } of yearsIn(text)) page.years.add(last);
  for (const [, short] of text.matchAll(/(?:\bFY ?|['’])(\d\d)(?!\d)/gi)) page.years.add(2000 + Number(short)).add(1900 + Number(short));
  for (const match of text.matchAll(SHORT)) {
    const [a, b] = [Number(match[1]), Number(match[2] ?? match[3])];
    page.dates.push(...[{ d: a, m: b }, { d: b, m: a }].filter(isDay));
  }
  for (const { m, y } of page.dates) {
    page.months.add(m);
    if (y) page.years.add(y);
  }
  for (const [word] of text.matchAll(/[\p{L}\p{M}]{3,}/gu)) {
    const month = MONTHS.get(word.toLowerCase());
    if (month) page.months.add(month);
  }
  return page;
}

// ---- An answer

const HEDGE = /(?:\b(?:about|around|approximately|approx|roughly|nearly|almost|over|above|under|below|more than|less than|fewer than|close to|just|some|circa|ca|c)\.?|[~≈<>]) ?(?:us)?[$€£₹]? ?$/i;
const TIME = /\b\d{1,2}(?:[:.]\d{2}){1,2} ?(?:[ap]\.?m\b\.?)|\b\d{1,2}(?::\d{2}){1,2}(?!\d)(?:[.,]\d+)?|\b\d{1,2} ?h(?:ours?|rs?)?,?(?: and)? ?\d{1,2} ?m(?:in(?:ute)?s?)?\b|\b\d{1,2} ?(?:[ap]\.?m\b\.?|uhr\b)|\b24\/7\b/gi;
const DURATION = /^[ -]?(?:sec|second|min|minute|hr|hour|day|week|month|year|yr)s?\b/i;
const COMPARES = /\b(?:more|less|fewer|higher|lower|bigger|smaller|cheaper|extra|ahead|behind|difference|differ|gap|margin|total|together|combined|altogether|sum|left|remaining|rest|between|rose|fell|grew|up|down)\b/i;
const WON = /\b(?:won|wins?|beat|lost|los[et]|defeat\w*|drew|draw|scored?|lead|led|result|victory)\b/i;

/** The numbers and dates an answer states in `raw`, leaving out names, list numbers, times and citations. */
export function figuresIn(raw: string): Figure[] {
  let text = normalize(raw).replace(/\*\*|__|\s/g, (mark) => (/\s/.test(mark) ? " " : "")).replace(/ {2,}/g, " ");
  const blank = (start: number, end: number) => (text = text.slice(0, start) + "|".repeat(end - start) + text.slice(end));
  for (const pattern of [/^[ >#|]*(?:[-*+•] )?\d{1,3}[.)] /g, /\[[\d ,;–-]*\]/g, TIME]) text = text.replace(pattern, (part) => "|".repeat(part.length));

  const figures: Figure[] = [];
  let end = 0;
  // The longest of the readings that begin first: "4 November 2026", not "November 2026".
  for (const date of datesIn(text).sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (date.start < end) continue;
    end = date.end;
    // Only the ends of a range are stated.
    for (const readings of new Set([date.days[0], date.days.at(-1)!])) figures.push({ type: "date", readings });
    blank(date.start, date.end);
  }
  for (const { start, end: to, first, last } of yearsIn(text)) {
    figures.push({ type: "year", year: first }, { type: "year", year: last });
    blank(start, to);
  }

  const sentence: NumberFigure["sentence"] = { multipliers: numbersInWords(text), amounts: [], compares: COMPARES.test(text) };
  if (/\b(?:return|round.trip|both|pair)\b/i.test(text)) sentence.multipliers.push(2);
  if (/\b(?:year|yearly|annual|annually|annum)\b/i.test(text)) sentence.multipliers.push(12);
  for (const match of text.matchAll(NUMBER)) {
    const written = match[0];
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + written.length);
    const currency = CURRENCY.test(before);
    // Part of a name: A320, COVID-19. A version such as v26.1.0 is not.
    if (!currency && /[\p{Lu}\p{Ll}][-_]?$/u.test(before) && !/(?<!\p{L})v$/iu.test(before)) continue;
    let readings = readNumber(written);
    if (!readings.length) {
      if (/^\d+(?:\.\d+)+$/.test(written)) figures.push({ type: "version", text: written.replace(/(?:\.0)+$/, "") });
      continue;
    }
    const percent = PERCENT.test(after);
    const { scale } = scaleOf(after);
    const isDecade = /^['’]?s\b/.test(after) && Number(written) % 10 === 0;
    if (isYear(written) && !percent && !currency && scale === 1 && !isDecade) {
      figures.push({ type: "year", year: Number(written) });
      continue;
    }

    const plain = readings.map(({ value }) => value);
    const second = scale === 1 ? rangeScale(after) : 1;
    if (scale > 1) readings = readings.map(({ value, step }) => ({ value: value * scale, step: step * scale }));
    else if (second > 1) readings = [...readings, ...readings.map(({ value, step }) => ({ value: value * second, step: step * second }))];
    const doubtful = scale > 1 ? plain.map((value) => ({ value, step: 0 })) : [];
    if (written.includes(" ")) doubtful.push(...written.split(" ").map((part) => ({ value: Number(part.replace(",", ".")), step: 0 })));
    const isDuration = DURATION.test(after);
    const unit = moneyBefore(before) ?? unitAt(after.replace(/^ ?(?:lakh|crore|million|billion|trillion|thousand|bn|mn|cr|[mbk])s?\b/i, ""));
    const factors = isDuration ? [2, 3, 4, 5, 6, 7, 12, 24, 30, 60, 365] : unit && !moneyBefore(before) ? [10, 100, 1000] : /^ ?(?:bps\b|basis points?\b)/i.test(after) ? [100] : [];
    doubtful.push(...factors.flatMap((factor) => readings.flatMap(({ value, step }) => [{ value: value * factor, step: step * factor }, { value: value / factor, step: step / factor }])));

    const whole = plain.every(Number.isInteger);
    if (whole && plain[0] <= 100) sentence.multipliers.push(plain[0]);
    sentence.amounts.push(readings[0].value);
    const bare = whole && !percent && !currency && scale === 1;
    const isScore = WON.test(text) && (/^ ?[-–] ?\d{1,2}(?!\d)/.test(after) || /(?<!\d)\d{1,2} ?[-–] ?$/.test(before));
    figures.push({
      type: "number", readings, doubtful, percent, unit, isDuration, sentence, hedged: HEDGE.test(before),
      lenient:
        (bare && plain[0] <= 12 && !isScore) || // counted rather than read
        (percent && [0, 100].includes(plain[0])) || // "all of it"
        /^(?: times\b|-?fold\b| ?[x×](?!\p{L}))/iu.test(after) || // "2.7 times its budget"
        isDecade ||
        (bare && plain[0] < 1000 && !isDuration && /\p{Lu}[\p{L}\p{M}.]* $/u.test(before) && !/(?:^|[|.!?:] ?)\p{Lu}\p{Ll}* $/u.test(before)) || // a name: iPhone 17
        (isDuration && (/^\W?\w+[ -](?:ago|old|from now)\b/i.test(after.trimStart()) || /\baged? $/i.test(before))) ||
        /\d[^()\d]{0,24}\([^()\d]{0,12}$/.test(before), // the same figure in another unit
    });
  }
  return figures;
}

// ---- The comparison

/** "unsure" when the page does not have the figure as it is written, but could be where it comes from. */
export type Presence = "present" | "unsure" | "absent";

export function lookFor(figure: Figure, page: Page, now: Date): Presence {
  if (figure.type === "version") return new RegExp(`(?<![\\d.])${figure.text.replaceAll(".", "\\.")}(?!\\d)`).test(page.text) ? "present" : "absent";
  if (figure.type === "year") return yearIn(figure.year, page, now);
  if (figure.type === "date") return dateIn(figure.readings, page, now);

  const { readings, doubtful, hedged, percent, unit, isDuration, sentence, lenient } = figure;
  const isAny = (number: number) => readings.some(({ value }) => value === number);
  const isNear = (value: number, distance: number, values = page.numbers) => values.some((other) => Math.abs(value - other) <= distance * (1 + 1e-9) + 1e-9);
  // As exact as it is written: 1.5 million is 1,498,532 rounded.
  if (readings.some(({ value, step }) => isNear(value, step / 2))) return "present";
  if (isDuration && [...page.years].some((a) => [...page.years].some((b) => isAny(a - b)))) return "unsure"; // "73 years later"
  if (lenient || doubtful.some(({ value, step }) => isNear(value, step / 2))) return "unsure";
  // Given in miles or dollars where the page has kilometres or rupees.
  if (unit && !hasUnit(unit, page.text) && Object.keys(UNITS).some((other) => UNITS[other].family === UNITS[unit].family && hasUnit(other, page.text))) return "unsure";
  const amounts = percent ? page.percents : page.amounts;
  const isUnsure = readings.some(({ value, step }) => {
    if (!percent && sentence.multipliers.some((times) => times > 1 && !isAny(times) && isNear(value / times, 1e-6, amounts))) return true;
    if (!percent && sentence.amounts.some((other) => other !== value && [value - other, value + other].some((rest) => rest > 0 && isNear(rest, step / 2, amounts)))) return true;
    if (isNear(value, step * 0.999, amounts)) return true; // cut off instead of rounded
    if (hedged && amounts.some((other) => other >= value / 1.5 && other <= value * 1.5)) return true;
    const zeros = step === 1 && value >= 100 ? /0*$/.exec(String(value))![0].length : 0;
    const distance = (zeros ? 10 ** zeros : step) / 2;
    const exact = Math.min(step / 2, value * 0.02); // for figures worked out from others, of which there are many
    if (zeros && isNear(value, distance, amounts)) return true; // 1,500 for 1,498
    // Totals and differences of figures that stand together, or of any two when the sentence compares.
    if ((sentence.compares && page.amounts.length <= 100 ? [page.amounts, ...page.lines] : page.lines).some((line) => isWorkedOut(value, hedged ? distance : exact, line, percent, line === page.amounts))) return true;
    // Written in words in a language that is not read here, or grouped in another way.
    return step === 1 && ((!page.english && value <= 100) || (value >= 10_000 && page.digits.includes(String(value))));
  });
  return isUnsure ? "unsure" : "absent";
}

/** Whether two of the numbers give `value`: as a total or a difference, or (when they stand close together) a share or a rate. */
function isWorkedOut(value: number, distance: number, numbers: number[], percent: boolean, isWholePage: boolean): boolean {
  const isIt = (result: number) => Math.abs(result - value) <= distance;
  return numbers.some((a, i) =>
    numbers.slice(i + 1, isWholePage ? undefined : i + 6).some((b) => {
      if (!percent && (isIt(Math.abs(a - b)) || isIt(a + b))) return true;
      return !isWholePage && [[a, b], [b, a]].some(([x, y]) => y !== 0 && (isIt((100 * x) / y) || (percent && isIt((100 * Math.abs(x - y)) / y))));
    })
  );
}

function yearIn(year: number, page: Page, now: Date): Presence {
  if (page.years.has(year)) return "present";
  // The current year goes without saying, and "ten years later" is for the answer to work out.
  if (year === now.getUTCFullYear() || page.relativeDay || page.relativeYear || !page.years.size) return "unsure";
  if (/\byears? (?:later|after|earlier|before)\b/i.test(page.text) && [...page.years].some((y) => page.numbers.includes(Math.abs(year - y)))) return "unsure";
  return "absent";
}

function dateIn(readings: Day[], page: Page, now: Date): Presence {
  const isSame = (a: Day, b: Day) => a.m === b.m && (a.d === undefined || a.d === b.d) && (!a.y || !b.y || a.y === b.y);
  if (readings.some((reading) => page.dates.some((date) => isSame(reading, date)))) return "present";
  if (page.relativeDay) return "unsure";
  // "July to September" is how an answer may spell out a quarter.
  if (/\bq[1-4]\b|\bquarter/i.test(page.text) && readings.every(({ d }) => d === undefined)) return "unsure";
  const isUnsure = readings.some(({ d, m, y = now.getUTCFullYear() }) => {
    // Today's date comes from Luno, not from the page; a day more or less is the time zone.
    if (d ? Math.abs(Date.UTC(y, m - 1, d) - now.getTime()) < 2 * 86_400_000 : y === now.getUTCFullYear() && m === now.getUTCMonth() + 1) return true;
    // Its parts are all there, only not together.
    return (!d || page.numbers.includes(d)) && (!page.months.size || page.months.has(m)) && (!page.years.size || page.years.has(y));
  });
  return isUnsure ? "unsure" : "absent";
}
