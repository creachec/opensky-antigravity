const CANONICAL_ROLES = Object.freeze([
  "top",
  "jungle",
  "mid",
  "adc",
  "support",
  "auto",
]);

const ROLE_ALIASES = Object.freeze({
  top: "top",
  topo: "top",
  toplane: "top",
  "top lane": "top",
  "top-lane": "top",
  "rota do topo": "top",
  "rota superior": "top",
  superior: "top",

  jungle: "jungle",
  jungler: "jungle",
  jg: "jungle",
  jng: "jungle",
  selva: "jungle",
  cacador: "jungle",
  cacadora: "jungle",
  floresta: "jungle",

  mid: "mid",
  meio: "mid",
  midlane: "mid",
  "mid lane": "mid",
  "mid-lane": "mid",
  "rota do meio": "mid",
  central: "mid",

  adc: "adc",
  bot: "adc",
  botlane: "adc",
  "bot lane": "adc",
  "bot-lane": "adc",
  "ad carry": "adc",
  adcarry: "adc",
  atirador: "adc",
  atiradora: "adc",
  marksman: "adc",
  carry: "adc",
  "rota inferior": "adc",
  inferior: "adc",

  support: "support",
  suporte: "support",
  sup: "support",
  supp: "support",
  suport: "support",

  auto: "auto",
  fill: "auto",
  preencher: "auto",
  qualquer: "auto",
  any: "auto",
});

function stripDiacritics(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function parseRole(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = stripDiacritics(raw)
    .toLowerCase()
    .replace(/[._/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (Object.hasOwn(ROLE_ALIASES, cleaned)) {
    const mapped = ROLE_ALIASES[cleaned];
    return mapped === "auto" ? null : mapped;
  }
  return null;
}

function normalizeRole(raw) {
  if (typeof raw !== "string") return "auto";
  const cleaned = stripDiacritics(raw)
    .toLowerCase()
    .replace(/[._/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "auto";
  return Object.hasOwn(ROLE_ALIASES, cleaned) ? ROLE_ALIASES[cleaned] : "auto";
}

const ROLE_PLAYBOOKS = Object.freeze({
  top: Object.freeze({
    id: "top",
    label: Object.freeze({ pt: "Topo (Top)", en: "Top Lane" }),
    roleQuest2026:
      "Top Role Quest (1200 pts): libera nível máximo 20, +600 XP imediato + 12.5% de XP futuro e Unleashed Teleport como 3º feitiço (ou TP aprimorado com escudo de 30% da vida máxima se já estiver de TP).",
    earlyTimers:
      "Minions 0:30, Buffs/Lobos/Acuâminas 0:55, Krugues/Grompe 1:07, Aronguejo 2:55, Larvas do Vazio 8:00 (despawn 14:45), Arauto 14:00–15:00, Barão 20:00.",
    gankGuidance:
      "Espere gank agressivo 3-camp entre 2:30–3:00 ou full clear + Aronguejo (2:55) entre 3:15–3:30 (gank 3:30–4:00). Puxe 3 waves para crash ou congele perto da torre quando o jungler inimigo terminar no lado superior.",
    roamingGuidance:
      "Use janelas de crash de cannon wave para ajudar nas Larvas do Vazio (8:00) ou invadir o top-side com seu jungler. Após completar a Top Role Quest, use o Unleashed TP/escudo para flanquear lutas de Dragão ou Barão mantendo pressão no split-push.",
    retreatTriggers:
      "Recue imediatamente se estiver avançado além do meio da rota sem ward no rio/tri-bush, se o jungler ou mid inimigo sumir no minimapa entre 2:30–4:00, se tomar desvantagem de nível 2/3/6 ou se estiver com pouca vida vulnerável a dive.",
    wardingGuidance:
      "Coloque ward no rio/tri-bush ou ponto de Faelight entre 2:25–2:45 para cobrir ganks 2:30–3:30. Mantenha Control Ward no tri-bush ou arbusto do rio para visão ampliada de Faelights e proteja flancos durante split-push.",
    waveAndRecall:
      "Aproveite crash na 3ª wave para cheater recall ou em cannon wave antes de resetar. Com Crystalline Overgrowth nas torres, estoure o cristal com ataque básico para garantir placas e First Turret (+300g) antes de recuar.",
    champSelectFocus:
      "Priorize counterpick de matchup ou blind-pick seguro. Verifique se o time precisa de frontline/engage ou split-pusher e equilibre dano físico/mágico com mid e jungle.",
  }),

  jungle: Object.freeze({
    id: "jungle",
    label: Object.freeze({ pt: "Selva (Jungle)", en: "Jungle" }),
    roleQuest2026:
      "Jungle Role Quest: evolução do companheiro (Gustwalker / Mossstomper / Scorchclaw) com Smite escalando em 600 / 1000 / 1400 de dano verdadeiro para controle de objetivos.",
    earlyTimers:
      "Minions 0:30, Buffs/Lobos/Acuâminas 0:55 (respawn Buff 5:00, campos pequenos 2:15), Krugues/Grompe 1:07, Aronguejo 2:55 (respawn 2:30), Dragão 5:00, Larvas 8:00, Arauto 14:00–15:00, Barão 20:00.",
    gankGuidance:
      "Janelas 2026: gank agressivo 3-camp em 2:30–3:00 ou full clear até 3:15–3:30 contestando Aronguejo (2:55) e gankando 3:30–4:00. Ganke rotas com inimigo avançado, sem Flash ou com CC aliado pronto; faça counter-gank rastreando o lado de início do jungler inimigo.",
    roamingGuidance:
      "Sequencie campos em direção ao próximo objetivo: Dragão (5:00), Larvas do Vazio (8:00), Arauto (14:00) e Barão (20:00). Só force objetivo com prioridade de rota ou após abater/expulsar o jungler adversário.",
    retreatTriggers:
      "Recue de invasões ou lutas no rio se suas rotas adjacentes não tiverem prioridade, se estiver sem Smite pronto para o objetivo ou se o suporte/mid inimigo desaparecer primeiro do minimapa.",
    wardingGuidance:
      "Use ward inicial nos Acuâminas/entrada inimiga para rastrear pathing, troque para Oracle Lens (Lente do Oráculo) antes de ganks e objetivos, e coloque Control Wards nos Faelights próximos aos pits de Dragão/Larvas/Barão.",
    waveAndRecall:
      "Resete 45–60s antes de Dragão (5:00), Larvas (8:00) ou Barão (20:00) para gastar ouro em picos de item e renovar Control Ward. Ajude a empurrar a wave após um gank bem-sucedido (First Blood +100g) para quebrar o freeze inimigo.",
    champSelectFocus:
      "Escolha conforme a necessidade da composição (engage, AP/AD balance, clear rápido ou gank nível 3). Avalie prioridade das lanes para proteger seu primeiro clear contra invasores.",
  }),

  mid: Object.freeze({
    id: "mid",
    label: Object.freeze({ pt: "Meio (Mid)", en: "Mid Lane" }),
    roleQuest2026:
      "Mid Role Quest (1350 pts): concede upgrade gratuito para Botas Tier-3 e Empowered Recall (base acelerada para manter tempo de mapa e roams).",
    earlyTimers:
      "Minions 0:30, Buffs/Acuâminas 0:55, Krugues/Grompe 1:07, Aronguejo 2:55, Dragão 5:00, Larvas do Vazio 8:00, Arauto 14:00–15:00, Barão 20:00.",
    gankGuidance:
      "Fique atento a ganks de nível 3 entre 2:30–3:00 e após full clear/Aronguejo (3:15–3:30). Jogue colado (lean) no lado do rio em que você tem visão ou onde seu jungler está posicionado.",
    roamingGuidance:
      "Empurre a wave (especialmente cannon wave) completamente sob a torre inimiga antes de rotacionar para Aronguejo (2:55), bot/top ou Larvas (8:00). Com Empowered Recall da Mid Role Quest, resete rápido após crash e saia direto para o roam sem perder minions.",
    retreatTriggers:
      "Recue quando estiver sem mana/dash no lado sem ward, quando o suporte inimigo sumir da bot lane após base ou quando o adversário atingir nível 2/6 primeiro com onda empurrando para ele.",
    wardingGuidance:
      "Coloque ward nos Acuâminas inimigos (1:10–1:25) ou no Faelight/pixel bush do rio entre 2:20–2:40. Mantenha Control Ward no rio para negar visão inimiga; assassinos/roamers trocam para Oracle Lens e magos imóveis pegam Farsight (Azul) no nível 9.",
    waveAndRecall:
      "Crash em cannon wave antes de dar recall para não perder XP/CS e acelerar a Mid Role Quest (1350 pts). Em lutas de torre, aproveite Crystalline Overgrowth para estourar placas e First Turret (+300g).",
    champSelectFocus:
      "Priorize waveclear e prioridade de rota para ajudar o jungler no rio, ou scaling seguro contra assassinos. Feche o dano AP/AD da composição e bane matchups que anulem seu roam.",
  }),

  adc: Object.freeze({
    id: "adc",
    label: Object.freeze({ pt: "Atirador (ADC / Bot)", en: "Bot Lane (ADC)" }),
    roleQuest2026:
      "ADC / Bot Role Quest: ouro bônus e 7º slot dedicado exclusivamente para botas, liberando todos os 6 slots principais para 6 itens Lendários (crítico base de 200%).",
    earlyTimers:
      "Minions 0:30, Buffs 0:55, Aronguejo 2:55, janela de gank bot 2:30–3:30, Dragão 5:00 (respawn 5:00), Larvas 8:00, Arauto 14:00, Barão 20:00.",
    gankGuidance:
      "Fique alerta a ganks 3-camp (2:30–3:00), full clear + Aronguejo (3:15–3:30) e roams do mid a partir do nível 6. Não avance para bater na torre sem visão do rio/tri-bush quando o jungler inimigo estiver desaparecido.",
    roamingGuidance:
      "No início, priorize farm seguro e prioridade de wave para o Dragão (5:00). Após cair a primeira torre (First Turret +300g), rotacione para o mid para controlar ondas com segurança e chegar rápido em objetivos neutros.",
    retreatTriggers:
      "Recue se o suporte inimigo tiver nível 2 antes (2ª wave, 3º melee), se seu suporte estiver dando roam sem visão no rio, se você estiver com pouca vida sob risco de dive ou sem Flash contra assassinos/engage.",
    wardingGuidance:
      "Use ward no rio/tri-bush antes de 2:30 e aproveite os Faelights da bot/rio para visão expandida contra flancos. No nível 9, troque imediatamente para Farsight Alteration (Blue Trinket) para checar arbustos e pits de longe sem se expor.",
    waveAndRecall:
      "Busque recalls sincronizados com seu suporte em picos de ouro (ex.: B.F. Sword / Noonquiver / componente de 1º item) após crash de cannon wave. Aproveite o 7º slot de botas da Bot Role Quest para não travar espaço de componentes rumo aos 6 Lendários.",
    champSelectFocus:
      "Combine com o suporte (engage/all-in, poke ou enchanter) e escolha alcance/self-peel contra times de dive ou DPS consistente contra tanques.",
  }),

  support: Object.freeze({
    id: "support",
    label: Object.freeze({ pt: "Suporte (Support)", en: "Support" }),
    roleQuest2026:
      "Support Role Quest: evolução do World Atlas (3 wards) + slot dedicado para Control Ward (tecla padrão V), mantendo os slots principais livres para itens.",
    earlyTimers:
      "Minions 0:30, Buffs 0:55, corrida do nível 2 na 2ª wave, Aronguejo 2:55, Dragão 5:00, Larvas do Vazio 8:00, Arauto 14:00, Barão 20:00.",
    gankGuidance:
      "Proteja a bot lane nas janelas 2:30–3:00 e 3:15–3:30 rastreando o lado do jungler inimigo. Prepare ganks do seu jungler controlando visão nos arbustos da lane e segurando CC para o engage garantido.",
    roamingGuidance:
      "Rotacione para o mid ou Larvas do Vazio (8:00) logo após dar crash de cannon wave ou na volta da base, quando seu ADC puder farmar seguro sob a torre. Avise/recue antes que o ADC fique 1v2 em wave empurrada.",
    retreatTriggers:
      "Recue quando estiver sem wards/Faelights ativos ao avançar na selva inimiga, quando perder a corrida do nível 2, ou quando o jungler/mid inimigo desaparecer enquanto você limpa visão sozinho.",
    wardingGuidance:
      "Mantenha sempre Control Ward no slot dedicado (tecla V). Assim que evoluir o World Atlas, troque o trinket para Oracle Lens (Lente do Oráculo) e monte linha de visão nos Faelights 45–60s antes de Dragão (5:00), Larvas (8:00), Arauto (14:00) e Barão (20:00).",
    waveAndRecall:
      "Ajude o ADC a garantir nível 2 (primeira wave + 3 melees da segunda) e dê crash antes de resetar para recarregar cargas do World Atlas e repor Control Wards na tecla V.",
    champSelectFocus:
      "Sinergize com o ADC e cubra o que falta na comp (engage/frontline, peel/enchanter ou disengage contra dive). Pense no 2v2 da lane e na capacidade de roam para Larvas (8:00).",
  }),

  auto: Object.freeze({
    id: "auto",
    label: Object.freeze({ pt: "Geral / Auto", en: "Auto / All Roles" }),
    roleQuest2026:
      "Season 2026 Role Quests ativas: Top (nível 20 + TP/escudo), Mid (Botas T3 grátis + Empowered Recall), ADC (ouro bônus + 7º slot de botas), Jungle (companheiro Smite 600/1000/1400), Support (World Atlas + slot Control Ward na tecla V).",
    earlyTimers:
      "Minions 0:30, Buffs/Lobos/Acuâminas 0:55, Krugues/Grompe 1:07, Aronguejo 2:55, ganks 2:30–3:00 e 3:15–3:30, Dragão 5:00, Larvas 8:00, Arauto 14:00–15:00, Barão 20:00.",
    gankGuidance:
      "Monitore o minimapa nas janelas 2:30–3:00 (3-camp) e 3:15–3:30 (full clear + Aronguejo 2:55). Jogue para o lado com visão e acompanhe pings/desaparecimentos do mid e jungler.",
    roamingGuidance:
      "Só rotacione após empurrar a wave sob a torre inimiga (especialmente cannon wave) e prepare posição 45s antes de Dragão (5:00), Larvas (8:00), Arauto (14:00) e Barão (20:00).",
    retreatTriggers:
      "Recue ao ficar avançado sem ward, quando inimigos somem do minimapa, em desvantagem de nível 2/6 ou com vida baixa sob risco de dive.",
    wardingGuidance:
      "Use Control Wards e priorize os pontos de Faelights (visão expandida na Season 2026). Adapte o trinket: Oracle Lens para jungle/suporte/roamers e Farsight (Azul) nível 9 para carries frágeis.",
    waveAndRecall:
      "Dê crash antes de voltar base, respeite picos de ouro para itens-chave e aproveite Crystalline Overgrowth nas torres para acelerar placas e First Turret (+300g).",
    champSelectFocus:
      "Equilibre dano AP/AD, frontline/engage e waveclear; priorize counterpick nas lanes solo e sinergia na bot lane.",
  }),
});

function formatRoleGuidance(role) {
  const canonical = normalizeRole(role);
  const pb = ROLE_PLAYBOOKS[canonical] || ROLE_PLAYBOOKS.auto;
  return [
    `Rota ativa: ${pb.label.pt}`,
    `Role Quest 2026: ${pb.roleQuest2026}`,
    `Timers: ${pb.earlyTimers}`,
    `Ganks: ${pb.gankGuidance}`,
    `Roaming/Objetivos: ${pb.roamingGuidance}`,
    `Recuo/Perigo: ${pb.retreatTriggers}`,
    `Visão/Faelights: ${pb.wardingGuidance}`,
    `Wave/Recall: ${pb.waveAndRecall}`,
    `Champ Select: ${pb.champSelectFocus}`,
  ].join("\n");
}

module.exports = {
  CANONICAL_ROLES,
  ROLE_PLAYBOOKS,
  normalizeRole,
  parseRole,
  formatRoleGuidance,
};
