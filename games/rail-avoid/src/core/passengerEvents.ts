/** Passenger event content. Resolution logic lives in sim/simEvents.ts. */
import type { PassengerEventDef, WeatherKind } from './types';

export const PASSENGER_EVENTS: PassengerEventDef[] = [
  {
    id: 'stowaway', title: 'Stowaway', negative: false,
    text: 'A stowaway is found hiding among the coal. She says she was a rail surveyor before the void came.',
    options: [
      { label: 'Welcome her aboard', desc: 'Gain a Surveyor crew member. -4 food.', requires: { resource: 'food', amount: 4 } },
      { label: 'Put her to work shovelling', desc: '+6 coal now. She leaves at the next stop.' },
      { label: 'Leave her at the next stop', desc: 'Nothing happens. Morale -5.' },
    ],
  },
  {
    id: 'sickness', title: 'Fever in the Coach', negative: true,
    text: 'Three passengers have a fever. Others are muttering about quarantine.',
    options: [
      { label: 'Treat them', desc: 'Requires a Medical Car. Passengers recover; morale +10.', requires: { car: 'medical' } },
      { label: 'Ration medicine', desc: '-6 food. One passenger may not make it.', requires: { resource: 'food', amount: 6 } },
      { label: 'Isolate them in the last car', desc: 'Lose up to 3 passengers. Morale -10.' },
    ],
  },
  {
    id: 'hungry', title: 'Empty Bowls', negative: true,
    text: 'Passengers are demanding a proper meal. A few are eyeing the cargo hold.',
    options: [
      { label: 'Open the stores', desc: '-8 food. Morale +12.', requires: { resource: 'food', amount: 8 } },
      { label: 'Hold the line', desc: 'Morale -15. Riot risk if morale is low.' },
      { label: 'Promise the next farm', desc: 'Morale -5. No food is handed out.' },
    ],
  },
  {
    id: 'volunteer', title: 'The Volunteer', negative: false,
    text: 'An old artillery sergeant among the passengers offers to crew a turret.',
    options: [
      { label: 'Accept', desc: 'Gain a Gunner crew member.' },
      { label: 'Decline politely', desc: 'Morale +3.' },
    ],
  },
  {
    id: 'childs_map', title: "A Child's Map", negative: false,
    text: 'A child shows you a crayon map of an old spur line her father used to drive.',
    options: [
      { label: 'Follow the drawing', desc: '+8 rails from a hidden cache.' },
      { label: 'Trade her sweets for it', desc: '-2 food, +12 rails.', requires: { resource: 'food', amount: 2 } },
    ],
  },
  {
    id: 'mutiny', title: 'Mutiny Whispers', negative: true,
    text: 'A group of passengers wants to turn back toward the void to find family. They are armed.',
    options: [
      { label: 'Talk them down', desc: 'Requires a Sleeper Coach. Morale +8.', requires: { car: 'sleeper' } },
      { label: 'Bribe them with scrap', desc: '-12 scrap. Morale +4.', requires: { resource: 'scrap', amount: 12 } },
      { label: 'Put them off the train', desc: 'Lose up to 4 passengers. Morale -8.' },
    ],
  },
  {
    id: 'salvage', title: 'Salvage Party', negative: false,
    text: 'Passengers spotted a wreck by the line and want to strip it while the train slows.',
    options: [
      { label: 'Slow down for salvage', desc: '+14 scrap, +10 ammo. Train stops 12 s (stop pressure).' },
      { label: 'Keep moving', desc: 'Nothing lost.' },
    ],
  },
  {
    id: 'engineer', title: 'Broken Gauge', negative: false,
    text: 'A passenger who worked the yards notices the boiler gauge is lying. She could recalibrate it.',
    options: [
      { label: 'Let her at it', desc: 'Gain an Engineer crew member. -3 scrap.', requires: { resource: 'scrap', amount: 3 } },
      { label: 'Not now', desc: 'Nothing happens.' },
    ],
  },
  {
    id: 'birthday', title: 'A Small Celebration', negative: false,
    text: "It's someone's birthday. The coach wants to sing.",
    options: [
      { label: 'Share some food', desc: '-3 food. Morale +12.', requires: { resource: 'food', amount: 3 } },
      { label: 'Quietly', desc: 'Morale +4.' },
    ],
  },
  {
    id: 'fire_drill', title: 'Smoke in the Sleeper', negative: true,
    text: 'A cooking fire got out of hand in a passenger car.',
    options: [
      { label: 'Vent and douse', desc: 'Requires a Radiator Car. No damage.', requires: { car: 'radiator' } },
      { label: 'Fight it by hand', desc: 'Random passenger car takes 20 damage and +30 heat.' },
    ],
  },
  {
    id: 'medic_offer', title: 'The Field Nurse', negative: false,
    text: 'A field nurse among the refugees is quietly treating the wounded. She asks for a proper post.',
    options: [
      { label: 'Give her a post', desc: 'Gain a Medic crew member.' },
      { label: 'Give her supplies instead', desc: '-4 food. Morale +6.', requires: { resource: 'food', amount: 4 } },
    ],
  },
  {
    id: 'ammo_cache', title: 'Hidden Ammunition', negative: false,
    text: 'A former militiaman admits he smuggled crates of ammunition aboard.',
    options: [
      { label: 'Confiscate it', desc: '+24 ammo. Morale -3.' },
      { label: 'Buy it from him', desc: '-6 scrap, +30 ammo.', requires: { resource: 'scrap', amount: 6 } },
    ],
  },
  {
    id: 'mechanic', title: 'Grease and Grit', negative: false,
    text: 'A passenger has been secretly fixing the bogies at night. Crew say the ride is smoother.',
    options: [
      { label: 'Make it official', desc: 'Gain a Mechanic crew member.' },
      { label: 'Thank him', desc: 'Every car repairs 10 HP.' },
    ],
  },
  {
    id: 'void_sermon', title: 'The Preacher', negative: true,
    text: 'A preacher claims the void is a mercy. Some passengers want to walk into it.',
    options: [
      { label: 'Let the medics talk to them', desc: 'Requires a Medical Car. Morale +5.', requires: { car: 'medical' } },
      { label: 'Lock the doors at night', desc: 'Morale -6. No one leaves.' },
      { label: 'Let them go', desc: 'Lose up to 5 passengers. Morale +2 among the rest.' },
    ],
  },
];

/** Where or when a contextual event is true. Checked by eventContextHolds in eventRequirements.ts. */
export interface EventContext { weather?: WeatherKind[]; night?: boolean; line?: number }
export interface ContextEventDef extends PassengerEventDef { context: EventContext }

/**
 * Scheduled like passenger events, but only join the draw while their context holds.
 * The run is frozen while a choice is open, so the copy stays true until it is answered.
 */
export const CONTEXT_EVENTS: ContextEventDef[] = [
  // ---- weather
  {
    id: 'weather_rain', title: 'Rain on the Coach Roof', negative: false, context: { weather: ['rain', 'storm'] },
    text: 'Rain has found every seam in the coach roof. The cook wants barrels under the drips. The passengers want a roof.',
    options: [
      { label: 'Set out the barrels', desc: '+7 food. The coach stays wet: morale -5.' },
      { label: 'Patch the roof', desc: '-5 scrap. Morale +9.', requires: { resource: 'scrap', amount: 5 } },
      { label: 'Open the hatches and let it in', desc: 'Every car sheds 30 heat. Morale -4.' },
    ],
  },
  {
    id: 'weather_ashfall', title: 'Ash in the Vents', negative: true, context: { weather: ['ashfall'] },
    text: 'Ash is falling thick enough to shovel. It has found the coach vents, and the passengers have found the conductor.',
    options: [
      { label: 'Plate over the vents', desc: '-5 scrap. Morale +8.', requires: { resource: 'scrap', amount: 5 } },
      { label: 'Sift it for clinker', desc: '+8 coal. Everyone gets a shovel: morale -5.' },
      { label: 'Let it settle on the roofs', desc: 'Costs nothing now. Every car gains 12 heat.' },
    ],
  },
  // ---- night
  {
    id: 'night_lamps', title: 'Lamps After Dark', negative: false, context: { night: true },
    text: 'It is dark out and every coach window is lit. Anyone on the hills can count the passengers.',
    options: [
      { label: 'Keep them lit and post a watch', desc: '-12 ammo, mostly at shadows. Morale +8.', requires: { resource: 'ammo', amount: 12 } },
      { label: 'Work through the night', desc: '-5 scrap. Every car repairs 12 HP.', requires: { resource: 'scrap', amount: 5 } },
      { label: 'Douse them and burn the oil', desc: '+7 coal. Morale -4.' },
    ],
  },
  // ---- which main line the train is on
  {
    id: 'line_central', title: 'The Platelayer\u2019s Bill', negative: false, context: { line: 0 },
    text: 'A Central Line platelayer trots beside the engine with a bill for coal. You have not had the coal yet. He is strict about the order.',
    options: [
      { label: 'Pay it and take the coal', desc: '-5 scrap, +11 coal.', requires: { resource: 'scrap', amount: 5 } },
      { label: 'Settle in spare rails', desc: '-6 rails, +12 scrap.', requires: { resource: 'rails', amount: 6 } },
      { label: 'Point at the void behind you', desc: 'He withdraws the bill. Morale +2.' },
    ],
  },
  {
    id: 'line_northern', title: 'The Miners\u2019 Handcar', negative: false, context: { line: 1 },
    text: 'Northern Line miners have lifted their handcar off the rails to let you by. They have iron, blasting powder and no supper.',
    options: [
      { label: 'Trade supper for iron', desc: '-6 food, +12 scrap.', requires: { resource: 'food', amount: 6 } },
      { label: 'Buy the powder', desc: '-8 scrap, +24 ammo.', requires: { resource: 'scrap', amount: 8 } },
      { label: 'Sound the whistle and pass', desc: 'They wave. Morale +2.' },
    ],
  },
  {
    id: 'line_southern', title: 'Milk Churns, Unattended', negative: false, context: { line: 2 },
    text: 'Full churns stand on a Southern Line loading bank beside a chalked price and a tin for the money. The void is coming. The price has not changed.',
    options: [
      { label: 'Pay the chalked price', desc: '-5 scrap, +10 food.', requires: { resource: 'scrap', amount: 5 } },
      { label: 'Take them and leave the tin', desc: '+8 food. The passengers saw: morale -7.' },
      { label: 'Leave them for the next train', desc: 'Morale +2.' },
    ],
  },
];

/** Events triggered by arriving at special nodes (never scheduled randomly). */
export const NODE_EVENTS: PassengerEventDef[] = [
  {
    id: 'node_shrine', title: 'The Rail Shrine', negative: false,
    text: 'An old shrine to the line-layers stands by the track. Two carved figures keep the door, and someone still lights the lamps. The crew waits for your word.',
    options: [
      { label: 'Bless the boiler', desc: 'Locomotive Boiler pressure +1 level (permanent power).' },
      { label: 'Anoint the couplings', desc: 'Every car repairs 40 HP and sheds its heat.' },
      { label: 'Offer 10 scrap', desc: '-10 scrap, +25 rails.', requires: { resource: 'scrap', amount: 10 } },
      { label: 'Leave it be', desc: 'Nothing happens. Morale +3.' },
    ],
  },
  {
    id: 'node_market', title: 'Trackside Market', negative: false,
    text: 'Traders have set up stalls on the platform. Prices are steep, but they have what the line does not.',
    options: [
      { label: 'Buy rails', desc: '-12 scrap, +10 rails.', requires: { resource: 'scrap', amount: 12 } },
      { label: 'Buy ammunition', desc: '-8 food, +30 ammo.', requires: { resource: 'food', amount: 8 } },
      { label: 'Sell ammunition', desc: '-25 ammo, +18 scrap.', requires: { resource: 'ammo', amount: 25 } },
      { label: 'Just browse', desc: 'Morale +2.' },
      { label: 'Rare goods: a relic', desc: '-6 Void Marks. Choose one of three relics.', requires: { marks: 6 } },
    ],
  },
  {
    id: 'node_wreck', title: 'The Wreck', negative: false,
    text: 'A derailed convoy lies rusting beside the line. One car looks salvageable if the crew can drag it onto the rails.',
    options: [
      { label: 'Salvage the car', desc: 'Couple a random tier-1 car if there is room (75%); otherwise +15 scrap.' },
      { label: 'Strip it for parts', desc: '+20 scrap, +10 ammo.' },
      { label: 'Search the cabins', desc: '+8 food, 50% chance of a mechanic; small chance of raiders nearby.' },
    ],
  },
];

export const SITE_EVENT: PassengerEventDef = {
  id: 'node_site', title: 'Expedition Site', negative: false,
  text: 'Ruins by the line. Lights move inside. Something worth taking, and something guarding it. The void will not wait while the crew is away.',
  options: [
    { label: 'Send an expedition', desc: 'Pick up to three crew. Timed-hit fight; win for a relic, marks and salvage. Each round costs void margin.', requires: { fitCrew: true } },
    { label: 'Scout the edge only', desc: '+6 scrap, +4 ammo. Nothing risked.' },
    { label: 'Keep rolling', desc: 'Morale +2.' },
  ],
};
NODE_EVENTS.push(SITE_EVENT);

/** Concealed encounters placed directly on the three main lines. */
export const MYSTERY_EVENTS: PassengerEventDef[] = [
  {
    id: 'mystery_cache', title: 'A Lockbox by the Line', negative: false,
    text: 'A signal lantern burns beside an iron-bound railway chest. No crew, no footprints, and no name on the manifest.',
    options: [
      { label: 'Break the seal', desc: 'Open it. The contents could be salvage, ammunition, Void Marks, or a relic.' },
      { label: 'Strip the fittings', desc: 'Take the certain prize: +12 scrap.' },
      { label: 'Leave the lonely box', desc: 'Keep moving. Morale +2.' },
    ],
  },
  {
    id: 'mystery_away', title: 'Lights Under the Platform', negative: true,
    text: 'Lanterns move beneath an abandoned platform. Someone has scratched three fresh tally marks into the stone.',
    options: [
      { label: 'Send an away team', desc: 'Choose up to three crew for a close-quarters expedition. Win salvage and a relic.', requires: { fitCrew: true } },
      { label: 'Sweep the platform edge', desc: '+7 scrap and +5 ammunition. Nothing risked.' },
      { label: 'Sound the whistle and roll', desc: 'Leave the lights behind. Morale +2.' },
    ],
  },
  {
    id: 'mystery_ambush', title: 'The False Signal', negative: true,
    text: 'The green lamp turns red as barricades rise on both sides of the train. Shapes are already moving through the smoke.',
    options: [
      { label: 'Punch through', desc: 'Resume immediately into a train ambush. Survive it for bonus Void Marks.' },
      { label: 'Throw a scrap decoy', desc: '-14 scrap. Draw the attackers off and depart safely.', requires: { resource: 'scrap', amount: 14 } },
      { label: 'Reverse under fire', desc: 'Avoid the main force, but the retreat costs 8 morale.' },
    ],
  },
  {
    id: 'mystery_survivor', title: 'One Lantern on the Line', negative: false,
    // Reached at a stop in any weather, so neither the title nor the text may claim one.
    text: 'A lone rail gunner waits beside a stranded handcar with a lit lantern in her hand. Cases of ammunition are stacked at her feet.',
    options: [
      { label: 'Make room for her', desc: '-4 food. Nils the Gunner joins your crew.', requires: { resource: 'food', amount: 4 } },
      { label: 'Trade for her ammunition', desc: '-5 food, +24 ammunition.', requires: { resource: 'food', amount: 5 } },
      { label: 'Wish her luck', desc: 'The train moves on. Morale -3.' },
    ],
  },
  {
    id: 'mystery_weapon', title: 'A Gun Car in the Weeds', negative: false,
    text: 'A damaged weapon car sits on a forgotten siding. Its wheels can turn, but the coupling and feed system need work.',
    options: [
      { label: 'Repair and couple it', desc: '-18 scrap. Add a damaged region-appropriate weapon car with starting ammunition.', requires: { resource: 'scrap', amount: 18 } },
      { label: 'Strip the weapon mount', desc: '+16 scrap and +12 ammunition.' },
      { label: 'Mark it on the chart', desc: '+4 rails from the abandoned siding.' },
    ],
  },
  {
    id: 'mystery_dock', title: 'The Drowned Interchange', negative: false,
    text: 'The rails end at a storm-dark fishing dock. A steam launch waits below while families and net-menders watch the train from the lantern platform.',
    options: [
      { label: 'Trade for the catch', desc: '-6 scrap, +18 food.', requires: { resource: 'scrap', amount: 6 } },
      { label: 'Take the stranded families', desc: 'Board up to 6 passengers. Morale +6.', requires: { car: 'coach' } },
      { label: 'Strip the old bridge works', desc: '+10 rails and +8 scrap. Morale -3.' },
    ],
  },
];
NODE_EVENTS.push(...MYSTERY_EVENTS);

export const CROSSROADS_EVENT: PassengerEventDef = {
  id: 'node_crossroads', title: 'The Keeper’s Signal', negative: false,
  text: 'A junction keeper needs help at the lower works.',
  // Stateful choices come from core/conversations.ts, not a second static table.
  options: [],
};
NODE_EVENTS.push(CROSSROADS_EVENT);

export function eventById(id: string): PassengerEventDef | undefined {
  const n = NODE_EVENTS.find(e => e.id === id);
  if (n) return n;
  return PASSENGER_EVENTS.find(e => e.id === id) ?? CONTEXT_EVENTS.find(e => e.id === id);
}
