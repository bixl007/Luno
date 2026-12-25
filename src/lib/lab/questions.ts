// The only questions the Lab answers. Shared by the page and the server.

const FORM = "Answer in about 250 words of plain paragraphs, without headings or lists.";

export const QUESTIONS = [
  "What happens after I type a web address and press Enter?",
  "Why is the sky blue at noon and red at sunset?",
  "How do noise-cancelling headphones work?",
  "Why does bread dough rise?",
];

/** What the model is asked. The page shows the question without the second sentence. */
export const promptFor = (question: number) => `${QUESTIONS[question]} ${FORM}`;

/** Written by hand, one for each question, for a Lab without an AI key. The page says so wherever it shows one. */
export const STAND_IN_ANSWERS = [
  `First the browser has to turn the name you typed into a number, because machines find each other by address, not by name. It asks a system called DNS, which works like a phone book spread over many computers. The answer is usually remembered for a while, so the next visit skips this step.

With the address in hand, the browser opens a connection to that server and the two agree on a secret key. This is what the padlock stands for: anyone in between can see that you are talking, but not what is said. The server also shows a certificate, so the browser knows it reached the right place and not an impostor.

Only now does the browser ask for the page. The server may read a file, or it may run a program that looks things up in a database and builds the page on the spot. It sends back text that describes the page, and that text names more things to fetch: styles, scripts, fonts and pictures. The browser requests many of them at the same time.

While they arrive, the browser is already working. It turns the text into a tree of elements, applies the styles, works out where every box belongs, and paints the result. Scripts then make the buttons and menus respond.

All of this often takes less than a second, and most of that time is spent waiting for signals to travel. That is why large sites keep copies of their files in many cities, close to the people who read them.`,

  `Sunlight looks white, but it is a mixture of all the colours of the rainbow. Each colour is a wave of a different length: red waves are long, blue ones are shorter.

On its way to your eyes the light passes through air, and air is made of molecules far smaller than any of these waves. Such tiny particles send light off in all directions, but not every colour equally. The shorter the wave, the more strongly it is scattered. Blue light is scattered several times more than red.

At noon the sun stands high and its light takes a short path through the air. Most of it reaches you directly, while part of the blue bounces around the whole sky before it arrives. So wherever you look, away from the sun, some blue light comes towards you, and the sky appears blue. Violet is scattered even more, but the sun sends less of it, the upper air absorbs some, and our eyes are less sensitive to it.

At sunset the light arrives at a flat angle and has to cross far more air. Along that long path nearly all the blue is scattered out of the beam before it gets to you. What is left is mostly orange and red, and it colours the clouds as well.

Dust and smoke can make a sunset stronger or duller, depending on the size of the particles. On Mars, where fine dust fills the thin air, it is the other way round: the sky is a dusty butterscotch by day, and the glow around the setting sun is blue.`,

  `Sound is a pattern of pressure moving through the air. When a wave pushes, the pressure rises a little, and when it pulls, the pressure falls. If two waves meet and one pushes exactly while the other pulls, they cancel, and there is less sound than either would make alone.

Noise-cancelling headphones use this on purpose. Small microphones on the outside of each cup listen to the noise around you. A chip works out the opposite wave, and the speaker plays it together with your music. At your ear the noise and its mirror image largely cancel each other, and the music remains.

The timing has to be very precise. The chip has only a tiny fraction of a second between hearing the noise outside and playing the answer inside. Many headphones therefore have a second microphone inside the cup, which hears what is left over and lets the chip correct itself all the time.

It works best on low, steady sounds, such as the engines of a plane or the hum of a fan. These waves are long and change slowly, so a small error in timing hardly matters. High sounds are short waves, and the same small error would spoil the match. Voices and clattering dishes also change too suddenly to be cancelled well.

For those the headphones rely on something much older: padding. Cushions that seal around the ear block high sounds well and low ones badly, which is exactly the opposite of what the electronics do. The two methods together cover most of what you would like not to hear.`,

  `Bread rises because of yeast, a living fungus so small that a single gram holds billions of cells. In dry form it sleeps. Warm water wakes it up, and it starts to eat.

Its food is sugar. Flour contains mostly starch, which yeast cannot eat directly, but enzymes in the flour cut the starch into sugars as soon as it gets wet. The yeast takes in the sugar and gives off two things: carbon dioxide, which is a gas, and a little alcohol.

Gas alone would simply escape. What holds it is gluten. When flour and water are mixed, two proteins in the wheat join into long, stretchy strands, and kneading lines them up into a net. The gas collects in small bubbles, the net stretches around them like thousands of tiny balloons, and the dough grows.

Temperature decides how fast this goes. In a warm kitchen the dough may double within an hour or so. In a fridge it can take a whole night, and that slow rise often tastes better, because other substances have time to form along the way.

In the oven everything speeds up for a few minutes. The gas expands, water turns to steam, and the loaf makes a last jump that bakers call oven spring. Then the heat kills the yeast, the gluten sets and the starch stiffens, so the bubbles stay where they are even after the gas has gone. The alcohol evaporates and leaves part of the smell of fresh bread. Every hole you see in a slice was once a bubble of gas made by yeast.`,
];
