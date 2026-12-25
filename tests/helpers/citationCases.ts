/** Texts as pages have them, with sentences that agree with the text (or can be worked out from it) and sentences that do not. */
export const CITATION_CASES: Record<string, [page: string, agree: string[], invented: string[]]> = {
  fed: [`Federal Reserve issues FOMC statement
December 16, 2026
The Committee decided to lower the target range for the federal funds rate by 1/4 percentage point to 3-1/4 to 3-1/2 percent. The unemployment rate has edged up to 4.4 percent. Inflation stands at 2.7 percent. Voting for the action were ten members; two preferred no change.`,
  ["The Fed cut rates by 0.25 percentage points on 16 December 2026 [1].","The new range is 3.25% to 3.5% [1].","The Fed cut rates by 25 basis points [1].","Unemployment is 4.4% and inflation 2.7% [1].","On Wednesday, Dec. 16, the FOMC voted 10–2 to cut rates [1].","The target range is now 3.25–3.50% [1].","Inflation is still above the 2% target [1]."],
  ["Unemployment rose to 5.1% [1].","The Fed met on 9 December 2026 [1].","Inflation stands at 3.9% [1]."]],
  weather: [`Bengaluru weather forecast
Fri 25 Dec | 27° / 16° | 10% rain | wind 12 km/h
Sat 26 Dec | 28° / 17° | 0% rain | wind 9 km/h
Sun 27 Dec | 26° / 16° | 40% rain | wind 15 km/h`,
  ["Tomorrow will reach 28°C with a low of 17°C [1].","- **Sunday, 27 December:** 26 °C, 40% chance of rain [1]","It is 27°C (81°F) today [1].","Winds stay under 15 km/h [1].","Highs are between 26 and 28 °C [1].","The average high is 27°C [1]."],
  ["Sunday will be 33°C [1].","There is a 75% chance of rain on Sunday [1]."]],
  ipl: [`IPL 2026 final: RCB 190/9 (20 ov) beat PBKS 184/7 (20 ov) by 6 runs at Narendra Modi Stadium, Ahmedabad, on June 3, 2026. Virat Kohli 43 (35). Krunal Pandya 2/17 was player of the match. Attendance 91,419.`,
  ["RCB beat PBKS by 6 runs in the IPL 2026 final [1].","RCB made 190/9 in 20 overs and PBKS replied with 184/7 [1].","Krunal Pandya took 2 for 17 [1].","Over 91,000 fans watched it in Ahmedabad on 3 June [1].","Kohli scored 43 off 35 balls at a strike rate of 122.86 [1]."],
  ["RCB made 201/5 [1].","The final was on 29 May 2026 [1].","Kohli scored 73 off 45 balls [1]."]],
  phone: [`Pixel 11 Pro specs: 6.3-inch display, 1280 x 2856 pixels, 120Hz. 50 MP + 48 MP + 48 MP cameras. 16GB RAM. 4,870 mAh battery. Starts at $999 / £999 / ₹1,09,999. Released August 28. Gets seven years of updates.`,
  ["The Pixel 11 Pro has a 6.3″ 120 Hz screen [1].","It has a 4870mAh battery and 16 GB of RAM [1].","In India it starts at ₹109,999 [1].","It costs $999 and was released on 28 August 2026 [1].","It has a triple camera (50 MP main, 48 MP ultrawide, 48 MP telephoto) [1].","Updates will run until 2033 [1].","It gets 7 years of updates [1].","The resolution is 1280×2856 [1].","| Price | $999 [1] |"],
  ["It has a 5,300 mAh battery [1].","It costs $1,199 [1].","It has a 200 MP camera [1]."]],
  wiki: [`Mount Everest is Earth's highest mountain above sea level. Its height was most recently measured in 2020 by Chinese and Nepali authorities as 8,848.86 m (29,031 ft 8+1⁄2 in). Edmund Hillary and Tenzing Norgay made the first documented ascent in 1953. As of May 2024, 340 people have died on Everest.`,
  ["Everest is 8,848.86 metres tall [1].","Everest is 8,849 m (29,032 ft) high [1].","Everest is 8.85 km high [1].","More than 340 people have died there as of May 2024 [1].","Everest is nearly 29,000 feet tall [1].","It was first climbed 73 years ago, in 1953 [1]."],
  ["Everest is 8,611 m tall [1].","It was first climbed on 29 May 1953 by Hillary and Norgay [1].","It was first climbed in 1978 [1].","About 900 people have died there [1]."]],
  company: [`Zomato parent Eternal Q2 FY26 results: consolidated net profit falls 63% YoY to Rs 65 crore; revenue from operations jumps 183% to Rs 13,590 crore vs Rs 4,799 crore a year ago. Published: 16 Oct 2025, 4:32 PM IST. Shares closed at Rs 348.05 on the NSE, down 2.1%.`,
  ["Eternal's net profit fell 63% to ₹65 crore in Q2 FY2026 [1].","Revenue nearly tripled to ₹13,590 crore from ₹4,799 crore [1].","Revenue was ₹135.9 billion (about $1.5 billion) [1].","Revenue rose 183% year-on-year to ₹13590 cr [1].","The shares closed at ₹348.05, a 2.1% drop [1].","The results came out on 16 October 2025 [1].","Profit was Rs. 65 Cr. in the July–September 2025 quarter [1].","Net profit was ₹650 million [1]."],
  ["Net profit was ₹176 crore [1].","Revenue rose 94% [1].","Results were published on 21 October 2025 [1]."]],
  eu: [`Der Bundestag hat am 18. März 2026 mit 513 zu 207 Stimmen zugestimmt. Das Sondervermögen umfasst 500 Milliarden Euro; davon gehen 100 Mrd. an die Länder. Die Inflation lag bei 2,3 Prozent.`,
  ["The Bundestag approved it on 18 March 2026 by 513 votes to 207 [1].","The fund is worth €500 billion, of which €100 billion goes to the states [1].","Inflation was 2.3% [1].","Der Fonds umfasst 500 Mrd. Euro [1].","A total of 720 members voted [1]."],
  ["The fund is worth €750 billion [1].","It passed on 25 March 2026 [1]."]],
  travel: [`Vande Bharat Express 20607: departs Chennai Central 05:50, arrives Mysuru 12:20. Distance 497 km. Runs all days except Wednesday. Fare: CC ₹1,365, EC ₹2,485 (incl. catering). Phone: +91 44 2535 3535`,
  ["Train 20607 leaves Chennai at 5:50 AM and reaches Mysuru at 12:20 PM [1].","The trip takes 6 hours 30 minutes and covers 497 km [1].","The trip takes about 6.5 hours [1].","Tickets cost ₹1,365 (chair car) or ₹2,485 (executive) [1].","It runs 6 days a week [1].","Call 044-25353535 to book [1].","A return trip in chair car costs ₹2,730 [1]."],
  ["Tickets cost ₹1,995 [1].","The distance is 612 km [1]."]],
  health: [`Adults should do at least 150 minutes of moderate-intensity activity a week or 75 minutes of vigorous intensity activity a week. A 2023 study of 30 million people found eleven minutes a day cut early death by 23%.`,
  ["Adults need 150 minutes (2.5 hours) of moderate exercise a week [1].","That is about 20 minutes a day [1].","Just 11 minutes a day lowers the risk of early death by 23% [1].","The study covered 30 million+ people [1].","Aim for 30 minutes on 5 days a week [1]."],
  ["It cuts early death by 41% [1].","The study covered 4 million people [1]."]],
  old: [`Titanic sank on the night of 14–15 April 1912 after striking an iceberg. Of the estimated 2,224 passengers and crew aboard, more than 1,500 died. The wreck was found in 1985 at a depth of about 12,500 feet (3,800 m).`,
  ["The Titanic sank on 15 April 1912 [1].","The Titanic sank in the early hours of April 15th, 1912, killing over 1,500 of the 2,224 people on board [1].","Around 2,200 people were aboard [1].","The wreck lies 3.8 km down [1].","About 67% of those aboard died [1].","Roughly 700 people survived [1].","The wreck was found 73 years later, in 1985 [1]."],
  ["The Titanic sank on 12 April 1912 [1].","The wreck was found in 1977 [1].","It carried 3,900 people [1]."]],
  gold: [`Gold Rate Today in India (25 December 2026)
24 Carat | ₹14,235 per gram | ₹1,42,350 per 10 grams
22 Carat | ₹13,048 per gram | ₹1,30,480 per 10 grams
Prices rose by ₹120 per gram since yesterday.`,
  ["24K gold costs ₹14,235 per gram today [1].","10 grams of 24-carat gold cost ₹1,42,350, and 22-carat ₹1,30,480 [1].","Prices are up ₹120 a gram from yesterday [1].","100 g of 24K gold would cost ₹14,23,500 [1].","22K gold is at Rs 13,048/g [1].","That is ₹1.42 lakh for 10 g of 24K [1].","24-carat gold is priced at INR 14235 per gram as of December 25, 2026 [1]."],
  ["24K gold costs ₹12,870 per gram [1].","Prices rose by ₹450 per gram [1]."]],
  node: [`Release schedule
Release | Status | Codename | Initial Release | Active LTS Start | End-of-life
22.x | Maintenance LTS | Jod | 2024-04-24 | 2024-10-29 | 2027-04-30
24.x | Active LTS | Krypton | 2025-05-06 | 2025-10-28 | 2028-04-30
26.x | Current | | 2026-05-05 | 2026-10-28 | 2029-04-30`,
  ["Node.js 24 (Krypton) is supported until 30 April 2028 [1].","Node 26 was first released on May 5, 2026 and became LTS on October 28 [1].","v22 reaches end of life in April 2027 [1].","Node 24 has been LTS since 28 Oct 2025 [1].","- `22.x` (Jod): maintenance until 2027-04-30 [1]","Each version is supported for about 30 months [1].","The latest line is 26.x [1]."],
  ["Node 24 is supported until 30 June 2028 [1].","Node 22 reaches end of life in 2031 [1]."]],
  f1: [`Lando Norris wins 2026 Abu Dhabi Grand Prix: Race results
1 | Lando Norris | McLaren | 58 laps | 1:26:33.291 | 25
2 | Max Verstappen | Red Bull | 58 | +5.832s | 18
3 | George Russell | Mercedes | 58 | +37.583s | 15
Final standings: Norris 408, Verstappen 396, Piastri 392`,
  ["Norris won the race in 1:26:33.291 [1].","Verstappen finished 5.832 seconds behind, with Russell 37.6 s back [1].","Norris took the title with 408 points, 12 ahead of Verstappen [1].","Norris beat Verstappen by 12 points (408 to 396) [1].","The race ran over 58 laps [1].","Norris ended the season on 408 points and Piastri third on 392 [1].","P2: Max Verstappen, +5.8s [1]."],
  ["Norris took the title with 423 points [1].","The race was 71 laps long [1]."]],
  movie: [`Avatar: Fire and Ash has grossed $1.08 billion worldwide against a budget of $400 million. The film runs 197 minutes and opened in theaters on December 19, 2025. It holds a 66% rating on Rotten Tomatoes from 312 reviews.`,
  ["The film has made over $1 billion worldwide [1].","It earned $1,080 million on a $400M budget [1].","It is 3 hours and 17 minutes long [1].","It runs for 3h 17m [1].","It opened on 19 December 2025 [1].","It has a 66% score based on 312 critics [1].","It made 2.7 times its budget [1].","It opened last December, a year ago [1].","It was released in December 2025 and grossed about $1.1 billion [1]."],
  ["It grossed $2.3 billion worldwide [1].","It has an 88% score [1].","It opened on 12 December 2025 [1]."]],
  es: [`El Real Madrid venció por 3-1 al Sevilla el sábado 19 de diciembre de 2026 ante 78.297 espectadores. Mbappé marcó dos goles (minutos 23 y 67). El equipo suma cuarenta y dos puntos en 17 jornadas.`,
  ["Real Madrid beat Sevilla 3–1 on 19 December 2026 [1].","78,297 fans watched the match [1].","Mbappé scored twice, in the 23rd and 67th minutes [1].","Madrid have 42 points after 17 games [1].","El Madrid ganó 3-1 el 19 de diciembre de 2026 [1].","Mbappé scored 2 goals [1]."],
  ["Real Madrid won in front of 81,044 fans [1].","The match was on 12 December 2025 [1]."]],
  immig: [`Processing fee: From 1 February 2027 the application fee for a Skilled Worker visa (up to 3 years) will be £819 if you apply outside the UK. The healthcare surcharge is £1,035 per year. You need at least £1,270 in savings. You'll usually get a decision within 3 weeks.`,
  ["The fee is £819 when applying from abroad [1].","The healthcare surcharge is £1,035 a year, so £3,105 for three years [1].","You must have £1,270 in savings [1].","You usually get a decision within 21 days [1].","The new fee applies from 1 Feb 2027 [1].","1. The application fee is £819 [1]","A decision usually takes about 3 weeks (15 working days) [1]."],
  ["The fee is £1,519 [1].","The new fee applies from 6 April 2027 [1]."]],
  sci: [`Researchers report a new exoplanet, TOI-4562 c, orbiting 1,130 light-years away. It has a mass of 5.77 Jupiter masses and completes an orbit every 3990 days. The paper appeared in Nature Astronomy on 11 Dec 2026 (doi:10.1038/s41550-026-02712-9). Surface temperature: -23 °C.`,
  ["TOI-4562 c is 1,130 light-years from Earth [1].","It is 5.8 times as massive as Jupiter [1].","A year there lasts 3,990 days, or about 10.9 Earth years [1].","The paper was published on 11 December 2026 in Nature Astronomy [1].","Its surface is at −23°C (−9°F) [1].","It weighs almost 6 Jupiters [1]."],
  ["It is 4,300 light-years away [1].","It has a mass of 9.12 Jupiter masses [1].","Its surface is at 180 °C [1]."]],
  bn: [`Dhaka metro line 6 carries around 4.1 lakh passengers a day, according to DMTCL. Total cost Tk 33,472 crore. The 21.26 km line has 17 stations. Fares range from Tk 20 to Tk 100.`,
  ["MRT Line 6 carries about 410,000 passengers daily [1].","The line is 21.26 km long with 17 stations [1].","It is roughly 21 km long [1].","It cost Tk 334.72 billion [1].","Fares are between 20 and 100 taka [1].","ঢাকা মেট্রোরেলে প্রতিদিন ৪.১ লাখ যাত্রী চলাচল করে [1]।","The line cost ৳33,472 crore (about US$2.8 billion) [1]."],
  ["It carries 7.5 lakh passengers daily [1].","The line has 29 stations [1]."]],
  iphone: [`iPhone 18 Pro review: The A20 Pro chip scores 4,012 in single-core Geekbench 7, about 11% faster than last year's A19 Pro. In our battery test it lasted 17 hours and 42 minutes. Prices start at $1,099 for 256GB, $1,299 for 512GB. Rating: 4.5/5. By Jane Doe, Sept. 22, 2026`,
  ["The iPhone 18 Pro starts at $1,099 with 256 GB of storage [1].","Its A20 Pro chip is around 11% faster than the A19 Pro [1].","It lasted 17h 42m, almost 18 hours, in the battery test [1].","Reviewers gave it 4.5 out of 5 stars [1].","The 512GB model is $200 more, at $1,299 [1].","The review from 22 September 2026 gives it 4.5/5 (90%) [1].","**Storage:** 256 GB / 512 GB [1]","It scored just over 4,000 in Geekbench 7 [1].","That's 11 % more than the 2025 model [1]."],
  ["It starts at $899 [1].","It is 34% faster than the A19 Pro [1].","The review is from 3 October 2026 [1]."]],
  law: [`Section 80C allows a deduction of up to Rs 1.5 lakh. Under the new regime, income up to Rs. 12,00,000 is tax free after a rebate under section 87A. The standard deduction is Rs 75,000. Slabs: 0-4 lakh nil; 4-8 lakh 5%; 8-12 lakh 10%; 12-16 lakh 15%; above 24 lakh 30%.`,
  ["Section 80C allows deductions of up to ₹1,50,000 [1].","Income up to ₹12 lakh is tax-free under the new regime [1].","Salaried people pay nothing up to ₹12.75 lakh, thanks to the ₹75,000 standard deduction [1].","Income between ₹8 lakh and ₹12 lakh is taxed at 10% [1].","Income above ₹24,00,000 is taxed at 30% [1].","The rebate is in Section 87A [1].","₹4–8 lakh: 5% [1]","| 12–16 lakh | 15% [1] |"],
  ["Section 80C allows deductions of up to ₹3 lakh [1].","The standard deduction is ₹90,000 [1].","Income above ₹24 lakh is taxed at 42% [1]."]],
  covid: [`WHO Director-General declared the end of COVID-19 as a public health emergency on 5 May 2023, 1,221 days after it was first alerted. More than 7 million deaths were reported to WHO; the true toll is estimated to be at least 20 million.`,
  ["The WHO ended the COVID-19 emergency on May 5, 2023 [1].","At least 20 million people are thought to have died, against about 7 million reported deaths [1].","It lasted 1,221 days, more than three years (about 3.3 years) [1].","That is nearly three times the 7 million reported [1].","The emergency ended in May 2023, over 3½ years ago [1].","Over 7,000,000 deaths were reported [1]."],
  ["The emergency ended on 11 June 2023 [1].","The true toll is estimated at 35 million [1]."]],
  ja: [`トヨタ自動車は2026年11月5日、2026年4〜9月期の連結決算を発表した。売上高は前年同期比5.8％増の24兆6307億円、営業利益は2兆56億円だった。従業員は約38万人。`,
  ["Toyota published its results on 5 November 2026 [1].","Sales rose 5.8% to ¥24.63 trillion [1].","Operating profit was about ¥2 trillion [1].","売上高は24兆6307億円で、5.8%増でした[1]。","Toyota has about 380,000 employees [1].","The results cover April to September 2026 [1].","営業利益は２兆円を超えました[1]。"],
  ["Sales rose 9.4% [1].","It published its results on 19 November 2026 [1]."]],
  rail: [`HS2: The government now expects the first trains between Old Oak Common and Birmingham to run between 2036 and 2039. The estimated cost, in 2019 prices, is £45bn-£57bn. More than 30,000 people work on the project; 75 per cent of tunnelling is complete.`,
  ["HS2 is expected to open between 2036 and 2039 [1].","It could cost £45 billion to £57 billion in 2019 prices [1].","It could cost between £45 and £57 billion [1].","Three quarters (75%) of the tunnelling is done [1].","Over 30,000 people are employed on it [1].","The upper estimate is £57,000 million [1].","The first trains may run in 2036–39, 10 to 13 years from now [1].","The estimates differ by £12bn [1]."],
  ["It could cost up to £98 billion [1].","It is expected to open in 2031 [1].","62% of the tunnelling is done [1]."]],
  recipe: [`Sourdough bread. Prep 30 mins, cook 45 mins. Ingredients: 500g strong white flour, 350ml water, 10g salt, 100g starter. Bake at 230C/210C fan/gas 8 for 30 minutes, then 15 minutes uncovered. Serves 12. 187 kcal per slice.`,
  ["You need 500 g of flour and 350 ml of water [1].","The dough is 70% hydration [1].","Bake it at 230 °C (450 °F) for 45 minutes in total [1].","Bake at 230°C, or 210°C with a fan [1].","1. Mix 500 g flour, 350 ml water and 100 g starter [1].","It takes about 75 minutes: 30 to prepare and 45 to bake [1].","Each of the 12 slices has 187 kcal [1].","It takes 1 hour 15 minutes [1].","You need 0.5 kg of flour [1]."],
  ["Bake it at 175 °C [1].","You need 820 g of flour [1].","Each slice has 264 kcal [1]."]],
  ru: [`Население Казани на 1 января 2026 года составило 1 329 825 человек. Средняя зарплата — 98,4 тыс. рублей. Город основан в 1005 году.`,
  ["Kazan had 1,329,825 inhabitants on 1 January 2026 [1].","About 1.33 million people live in Kazan [1].","The average wage is 98,400 roubles [1].","Kazan was founded in 1005 [1].","Население Казани — 1,33 млн человек [1].","Kazan is more than 1,000 years old [1]."],
  ["Kazan has 2.1 million inhabitants [1].","The average wage is 143,000 roubles [1]."]],
  chat: [`Our plans. Free: 5 projects. Pro: $12 per user/month billed annually ($15 billed monthly), 10,000 API calls. Business: $29 per user/month, SSO, 99.95% uptime SLA. Save 20% with yearly billing. Updated 11/02/2026.`,
  ["Pro costs $12 per user per month, or $15 if billed monthly [1].","That's $144 a year per user on Pro [1].","The Business plan ($29/user/month) has a 99.95% SLA [1].","Yearly billing saves 20% [1].","For a team of 10, Pro costs $120 a month [1].","Pro includes 10k API calls [1].","The page was updated on 2 November 2026 [1].","Business is $17 more per user than Pro [1]."],
  ["Pro costs $19 per user [1].","Business has a 99.5% SLA [1].","Yearly billing saves 35% [1]."]],
};
