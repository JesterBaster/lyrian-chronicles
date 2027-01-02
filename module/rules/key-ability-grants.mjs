/**
 * The ability a class's key ability gives beside itself: "Dragoon's Journey"
 * comes with Jump. Keyed by the key ability, with the document it is in the
 * player-abilities compendium. From content/, checked by tests/key-abilities.test.mjs.
 */
export const KEY_ABILITY_GRANTS = Object.freeze({
  "key-ability--advanced-artificing": ["ability--advanced-artificing", "f702fb12ac480c94"],
  "key-ability--adventurer-essentials": ["ability--presence-concealment", "322f41a6de8f26b4"],
  "key-ability--aerial-mage": ["ability--aerial-mode-switch", "f2afff3cc7a9d9e6"],
  "key-ability--aftershocks": ["ability--aftershock", "008edc1ef313241c"],
  "key-ability--armorsmith-basics": ["ability--armorsmith-basics", "9c0fb2b46ecb431b"],
  "key-ability--armorsmithing-expert": ["ability--armorsmithing-expert", "2d78b7e0c4116fb3"],
  "key-ability--artificer-basics": ["ability--artificer-basics", "fa118d33f61adaf4"],
  "key-ability--augmented-casting-increased-reach": ["ability--increased-reach", "a1cd73e1522806fc"],
  "key-ability--augmented-casting-persistent-spell": ["ability--persistent-spell", "634043ee61ab862d"],
  "key-ability--bone-armor": ["ability--bone-armor", "ba0e0c47e319b199"],
  "key-ability--boundless-wind": ["ability--boundless-wind-stance", "07416020c302e622"],
  "key-ability--cannon-expert": ["ability--rocket-jump", "73a456293e93865f"],
  "key-ability--carpenter-basics": ["ability--carpenter-basics", "c19bca269c656ecf"],
  "key-ability--celestial-artillery": ["ability--comet", "d8836e751436dca4"],
  "key-ability--cloudstep": ["ability--cloudstep", "daee9c09bd473840"],
  "key-ability--craft-weapons": ["ability--blacksmith-core-crafting", "784a72799582eb60"],
  "key-ability--culinary-basics": ["ability--culinary-basics", "8af2793372c374e3"],
  "key-ability--death-perception": ["ability--death-perception", "62687e2dbd1c7574"],
  "key-ability--discern-immunities": ["ability--discern-immunities", "46de85e7a5ff481e"],
  "key-ability--draw-elements": ["ability--draw-elements", "d166a6f714f4771a"],
  "key-ability--draw-elements-ii": ["ability--draw-elements-ii", "e76c2bae2a2da89e"],
  "key-ability--elemental-convergence": ["ability--elemental-convergence", "c4ba3dceca720bad"],
  "key-ability--empty-body": ["ability--empty-body", "7c2da6930511d7e8"],
  "key-ability--envenom-weapon": ["ability--envenom-weapon", "4feb63e9713c6b28"],
  "key-ability--eternal-mirane-cage": ["ability--eternal-mirane-cage", "ca0e285c9b9dcb59"],
  "key-ability--execute-the-heretic": ["ability--execute-heretic", "653abc215b0221c3"],
  "key-ability--expert-alchemist": ["ability--alchemeister-core-crafting", "dfa76cb15088fd59"],
  "key-ability--expert-farmer": ["ability--expert-farmer", "8c216553ae860872"],
  "key-ability--farming-basics": ["ability--farming-basics", "8823e1004c266473"],
  "key-ability--fire-stance": ["ability--tempestuous-fire-stance", "7293eb97d5106733"],
  "key-ability--five-harmonies": ["ability--luminous-form-stance", "030fe4a9c395988f"],
  "key-ability--focused-weapons": ["ability--forgemaster-core-crafting", "dc9c9fdf85badcda"],
  "key-ability--fungal-metabolite": ["ability--resist-poison", "d6ad5aba2c7d795d"],
  "key-ability--holy-orders": ["ability--holy-orders", "5c7e915624d937bf"],
  "key-ability--idol-s-journey": ["ability--one-beat-one-heart", "de52a5c28bab832c"],
  "key-ability--improvised-weaponry": ["ability--chair-grab", "6072ee55829e24f4"],
  "key-ability--independent-actor": ["ability--scout-s-retreat", "9557a2a8a7c9ee0a"],
  "key-ability--jump": ["ability--jump", "40e6bf4a4eb55d12"],
  "key-ability--knight-of-yggdrasil": ["ability--fluttering-blade", "90a60ef821552759"],
  "key-ability--knight-of-yggdrasil-ii": ["ability--fae-knight-style-willow-stance", "9acbe1b2a42c18b7"],
  "key-ability--look-of-death": ["ability--perish", "f5ccc38b188fa16f"],
  "key-ability--mage-armor": ["ability--mage-armor", "09549684e86f59be"],
  "key-ability--mage-of-the-tides": ["ability--blue-tide", "51bd6be6a8e0663b"],
  "key-ability--mage-s-journey": ["ability--sense-magic", "203cc6854a26d1e6"],
  "key-ability--maid-training": ["ability--graceful-service", "6e9fae3e1acd41a4"],
  "key-ability--mana-sight": ["ability--mana-sight", "735edd686a581a1c"],
  "key-ability--manifestor-s-journey": ["ability--secret-art-manifest", "6639b1347696ffa2"],
  "key-ability--martial-artist-s-journey": ["ability--discipline", "308e87fc1952fa64"],
  "key-ability--mass-index": ["ability--gravity-crush", "ca2ee1ac0fd59976"],
  "key-ability--medic-s-journey": ["ability--first-response", "cd27eb2d8504a3e5"],
  "key-ability--mission-control": ["ability--mind-connection", "b9b8fc325c9755b1"],
  "key-ability--mounted-basics": ["ability--spirit-jump", "3e7eb6d88a276608"],
  "key-ability--natural-cycle": ["ability--regrowth", "5a5a636f6bf72d1e"],
  "key-ability--ninja-style": ["ability--ninja-run", "6a742e6ab5daf339"],
  "key-ability--ninja-techniques": ["ability--genjutsu-kai", "72d10ba8bd764728"],
  "key-ability--past-self": ["ability--past-self", "8de83709f2be61cc"],
  "key-ability--peacekeeper": ["ability--final-warning", "1a32453b8da1c5bb"],
  "key-ability--petrification-eye": ["ability--unpetrify", "28e2a5ed76191046"],
  "key-ability--phantom-thief": ["ability--stolen-skill", "0bdb38762191add3"],
  "key-ability--puppet-grandmaster": ["ability--summon-piece", "541daef8d0f4b61e"],
  "key-ability--raise-undead": ["ability--raise-undead", "c35f1f775766b051"],
  "key-ability--ranger-s-journey": ["ability--status-assessment", "843b3c7f3968e3eb"],
  "key-ability--rapid-blasts": ["ability--ki-blast-ii", "340155b14afa3e78"],
  "key-ability--receive-oracle": ["ability--receive-oracle", "0bd06833f718b023"],
  "key-ability--resheathe": ["ability--resheathe", "ee2992d7f9ccf5ca"],
  "key-ability--rogue-s-journey": ["ability--feint", "57673bc250436bab"],
  "key-ability--saboteur": ["ability--presence-concealment", "322f41a6de8f26b4"],
  "key-ability--scholar-of-tactics": ["ability--take-cover", "f8083d979a6bad4b"],
  "key-ability--scientific-witchery": ["ability--begin-the-final-calculation", "4ced211a3cc066f5"],
  "key-ability--shared-darkness": ["ability--darkvision", "bd6c3aed06777ad2"],
  "key-ability--shield-the-fallen": ["ability--shield-the-fallen", "da92f3bbdf295329"],
  "key-ability--shrug-it-off": ["ability--vital-drive-ii", "45b33fccf836ac25"],
  "key-ability--soul-absorption": ["ability--soul-absorption", "38e4e6b15ba78744"],
  "key-ability--sound-the-retreat": ["ability--sound-the-retreat", "3146e87376b69cba"],
  "key-ability--spore-symbiote": ["ability--spore-symbiote", "088d9e5d714bde02"],
  "key-ability--status-assessment-ii": ["ability--status-assessment-ii", "fdfa2cd3a3fc709d"],
  "key-ability--store-time": ["ability--store-time", "aa758ba034010e5a"],
  "key-ability--stygian-comprehension": ["ability--dark-bolt", "cb7f91027b408b33"],
  "key-ability--summon-animal": ["ability--summon-animal", "33a471b39781f466"],
  "key-ability--summoning-basics": ["ability--attune-eidolon", "b9e6460d5a3b3c04"],
  "key-ability--superior-assessment": ["ability--status-assessment-iii", "c1180b066c9f39b7"],
  "key-ability--the-alchemist": ["ability--alchemist-core-crafting", "fc7f5ce9687d5399"],
  "key-ability--thread-of-reprieve": ["ability--thread-of-reprieve", "f3d340fc105719c4"],
  "key-ability--timberwright-s-core-crafting": ["ability--timberwright-s-core-crafting", "634e793f08e4acfe"],
  "key-ability--toxic-blast": ["ability--toxic-blast", "8cc5a7a5438ac9e0"],
  "key-ability--transfusion": ["ability--transfusion", "ab23470157071694"],
  "key-ability--transmutation-basics": ["ability--transmutation-basics", "a7c8abfe36191650"],
  "key-ability--transmutation-tricks": ["ability--transmuter-tricks", "f047d830bd5e29f7"],
  "key-ability--transmuter-of-life": ["ability--biohacking", "df972e664e78f821"],
  "key-ability--tremorsense": ["ability--tremorsense", "bf62e784bc8c0179"],
  "key-ability--vampiric-strength": ["ability--vampire-bite", "86bec7e08f410ce1"],
  "key-ability--vip-protection": ["ability--vip-protection", "41869238a9eec78c"],
  "key-ability--wind-master": ["ability--glide", "617f0d36a13c4061"]
});

/** What a class's key ability gives beside itself, or null. */
export function keyAbilityGrant(classSystem) {
  const grant = KEY_ABILITY_GRANTS[classSystem?.relationships?.key_ability];
  return grant ? {
    stableId: grant[0],
    uuid: `Compendium.lyrian-chronicles.player-abilities.Item.${grant[1]}`
  } : null;
}

/** Whether a class on the sheet has not given that ability yet. */
export function missingKeyAbilities(items = []) {
  const list = [...items];
  const known = new Set(list.filter((item) => item.type === "ability").map((item) => item.system.stableId));
  return list.some((item) => {
    const grant = item.type === "class" ? keyAbilityGrant(item.system) : null;
    return Boolean(grant) && !known.has(grant.stableId);
  });
}
