'use strict';
// Trouble Brewing script data.

const ROLES = {
  washerwoman:  { name: 'Washerwoman',   type: 'townsfolk', ability: 'You start knowing that 1 of 2 players is a particular Townsfolk.' },
  librarian:    { name: 'Librarian',     type: 'townsfolk', ability: 'You start knowing that 1 of 2 players is a particular Outsider. (Or that zero are in play.)' },
  investigator: { name: 'Investigator',  type: 'townsfolk', ability: 'You start knowing that 1 of 2 players is a particular Minion.' },
  chef:         { name: 'Chef',          type: 'townsfolk', ability: 'You start knowing how many pairs of evil players there are.' },
  empath:       { name: 'Empath',        type: 'townsfolk', ability: 'Each night, you learn how many of your 2 alive neighbours are evil.' },
  fortuneteller:{ name: 'Fortune Teller',type: 'townsfolk', ability: 'Each night, choose 2 players: you learn if either is a Demon. There is a good player that registers as a Demon to you.' },
  undertaker:   { name: 'Undertaker',    type: 'townsfolk', ability: 'Each night*, you learn which character died by execution today.' },
  monk:         { name: 'Monk',          type: 'townsfolk', ability: 'Each night*, choose a player (not yourself): they are safe from the Demon tonight.' },
  ravenkeeper:  { name: 'Ravenkeeper',   type: 'townsfolk', ability: 'If you die at night, you are woken to choose a player: you learn their character.' },
  virgin:       { name: 'Virgin',        type: 'townsfolk', ability: 'The 1st time you are nominated, if the nominator is a Townsfolk, they are executed immediately.' },
  slayer:       { name: 'Slayer',        type: 'townsfolk', ability: 'Once per game, during the day, publicly choose a player: if they are the Demon, they die.' },
  soldier:      { name: 'Soldier',       type: 'townsfolk', ability: 'You are safe from the Demon.' },
  mayor:        { name: 'Mayor',         type: 'townsfolk', ability: 'If only 3 players live & no execution occurs, your team wins. If you die at night, another player might die instead.' },
  butler:       { name: 'Butler',        type: 'outsider',  ability: 'Each night, choose a player (not yourself): tomorrow, you may only vote if they are voting too.' },
  drunk:        { name: 'Drunk',         type: 'outsider',  ability: 'You do not know you are the Drunk. You think you are a Townsfolk character, but you are not.' },
  recluse:      { name: 'Recluse',       type: 'outsider',  ability: 'You might register as evil & as a Minion or Demon, even if dead.' },
  saint:        { name: 'Saint',         type: 'outsider',  ability: 'If you die by execution, your team loses.' },
  poisoner:     { name: 'Poisoner',      type: 'minion',    ability: 'Each night, choose a player: they are poisoned tonight and tomorrow day.' },
  spy:          { name: 'Spy',           type: 'minion',    ability: 'Each night, you see the Grimoire. You might register as good & as a Townsfolk or Outsider, even if dead.' },
  scarletwoman: { name: 'Scarlet Woman', type: 'minion',    ability: 'If there are 5 or more players alive & the Demon dies, you become the Demon.' },
  baron:        { name: 'Baron',         type: 'minion',    ability: 'There are extra Outsiders in play. [+2 Outsiders]' },
  imp:          { name: 'Imp',           type: 'demon',     ability: 'Each night*, choose a player: they die. If you kill yourself this way, a Minion becomes the Imp.' },
};

// players: [townsfolk, outsiders, minions, demons]
const DIST = {
  5: [3, 0, 1, 1], 6: [3, 1, 1, 1], 7: [5, 0, 1, 1], 8: [5, 1, 1, 1], 9: [5, 2, 1, 1],
  10: [7, 0, 2, 1], 11: [7, 1, 2, 1], 12: [7, 2, 2, 1], 13: [9, 0, 3, 1], 14: [9, 1, 3, 1], 15: [9, 2, 3, 1],
};

const FIRST_NIGHT = ['minioninfo', 'demoninfo', 'evilbluffs', 'poisoner', 'washerwoman', 'librarian', 'investigator',
  'chef', 'empath', 'fortuneteller', 'butler', 'spy'];
const OTHER_NIGHTS = ['evilbluffs', 'poisoner', 'monk', 'imp', 'ravenkeeper', 'undertaker', 'empath',
  'fortuneteller', 'butler', 'spy'];

// 'evilbluffs': every living evil player confirms the good character they are bluffing.
module.exports = { ROLES, DIST, FIRST_NIGHT, OTHER_NIGHTS };
