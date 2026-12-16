import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
export const FISHPI_MINE_JUDGE_ID = "f154b100-6d69-4e65-8000-000000000001";
function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function signVoucher(privateKey, payload) {
  const key = await webcrypto.subtle.importKey(
    "jwk",
    privateKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await webcrypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(payload),
  );
  return `${payload}.${Buffer.from(sig).toString("base64url")}`;
}

// Only the real group deployment offers this preset. Legacy "group2" packets
// remain supported in rules.mjs so existing active/ended packets stay intact.
const groupReward = "group2";
const defaultChances = 99;
const defaultInterval = "3";

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2)
    throw new Error(`KDDB_PRESET_TARGET_CHANGED: ${before}`);
  return source.replace(before, () => after);
}

function groupJudge(source) {
  let code = replaceOnce(
    source,
    'hint: "按奖池、人数和每人挖几次算绿宝石的价，大约八成奖池能发出去"',
    'hint: "按奖池、人数和每人挖几次自动算绿宝石的价（局内按 0.1 记分，扣分与结算均概率取整），大约八成奖池能发出去"',
  );
  code = replaceOnce(
    code,
    "default: 20,\n    min: 1,\n    max: 99,",
    `default: ${defaultChances},\n    min: 1,\n    max: 99,`,
  );
  code = replaceOnce(
    code,
    '      { value: "30", label: "30 秒" },\n    ],\n    default: "1",',
    `      { value: "30", label: "30 秒" },\n    ],\n    default: "${defaultInterval}",`,
  );
  code = replaceOnce(
    code,
    "const POOL_TARGET = 0.8;",
    `const POOL_TARGET = 0.8;
const FISHPI_DECAY = /** @type {Record<string, number>} */ ({ easy: 0.003, normal: 0.005, tough: 0.011 });
const effChances = (chances, level) => {
  const d = FISHPI_DECAY[String(level)] ?? FISHPI_DECAY.normal;
  return (1 - Math.pow(1 - d, chances)) / d;
};`,
  );
  code = replaceOnce(
    code,
    `  if (params.reward === "price") {
    const price = Number(params.smallReward);
    if (!(price > 0)) return { hints };
    const people = hongbao.total / (price * chances * units);
    const many = Math.max(1, Math.round(people));
    if (people < FEW_PLAYERS) warnings.smallReward = \`价定得高，奖池大约够 \${many} 人挖完，一局会很快结束\`;
    else hints.smallReward = \`钻石 \${money(price * 5, hongbao)}；奖池大约够 \${many} 人挖完\`;
    return {
      hints,
      warnings,
      summary: [\`挖完的人平均领到约 \${money(price * chances * units, hongbao)}\`, "奖池发完这一局就结束"],
    };
  }
  const players = Math.min(2000, Number(params.players) || 20);
  const exact = (hongbao.total * POOL_TARGET) / (players * chances * units);
  const price = Math.max(1, Math.floor(exact));
  if (exact < 1) {
    warnings.players = \`奖池分给这么多人不够，每颗只能按最小的 \${money(1, hongbao)} 算，会提前分完\`;
    return { hints, warnings };
  }
  hints.players = \`每颗绿宝石 \${money(price, hongbao)}，钻石 \${money(price * 5, hongbao)}\`;
  return {
    hints,
    warnings,
    summary: [\`每人平均领到约 \${money((hongbao.total * POOL_TARGET) / players, hongbao)}\`, "大约八成奖池能发出去"],
  };`,
    `  const subUnits = hongbao.unit === "FPC" && hongbao.step === "1" ? 10 : 1;
  const eff = subUnits > 1 ? effChances(chances, params.level) : chances;
  const displayHb = subUnits > 1 ? { ...hongbao, step: "0.1" } : hongbao;
  if (params.reward === "price") {
    const price = Number(params.smallReward);
    if (!(price > 0)) return { hints };
    const people = hongbao.total / (price * eff * units);
    const many = Math.max(1, Math.round(people));
    if (people < FEW_PLAYERS) warnings.smallReward = \`价定得高，奖池大约够 \${many} 人挖完，一局会很快结束\`;
    else hints.smallReward = \`钻石 \${money(price * 5, hongbao)}；奖池大约够 \${many} 人挖完\`;
    return {
      hints,
      warnings,
      summary: [\`挖完的人平均领到约 \${money(price * eff * units, hongbao)}\`, "奖池发完这一局就结束"],
    };
  }
  const players = Math.min(2000, Number(params.players) || 20);
  const exact = (hongbao.total * subUnits * POOL_TARGET) / (players * eff * units);
  const price = Math.max(1, Math.floor(exact));
  if (exact < 1) {
    warnings.players = \`奖池分给这么多人不够，每颗只能按最小的 \${money(1, displayHb)} 算，会提前分完\`;
    return { hints, warnings };
  }
  hints.players = subUnits > 1
    ? \`每颗绿宝石 \${money(price, displayHb)}，钻石 \${money(price * 5, displayHb)}（结算按尾数概率取整为整数）\`
    : \`每颗绿宝石 \${money(price, hongbao)}，钻石 \${money(price * 5, hongbao)}\`;
  return {
    hints,
    warnings,
    summary: subUnits > 1
      ? [\`每人平均领到约 \${money((hongbao.total * POOL_TARGET) / players, hongbao)}（局内 0.1 粒度，扣分与结算概率取整）\`, "大约八成奖池能发出去"]
      : [\`每人平均领到约 \${money((hongbao.total * POOL_TARGET) / players, hongbao)}\`, "大约八成奖池能发出去"],
  };`,
  );
  return code;
}

// Adapt the FishPi bundle only: keep legacy "group2" intact, and add 0.1 FPC
// sub-unit accounting + deterministic stochastic rounding for penalties and claims.
export function groupGameRules(source) {
  let code = source.replaceAll("\r\n", "\n");
  const condition = `params.reward === "${groupReward}"`;

  // 1. Rules creation: legacy group2 + new __fishpiSub (0.1 FPC + stochasticRound)
  code = replaceOnce(
    code,
    `  const smallReward = params.smallReward == null || params.reward === "pool"
    ? rewardFor(pool, players, initialChances, difficulty, true, eyeEvery)
    : integer(params.smallReward, 10);`,
    `  const subUnits = params.__fishpiSub === 10 ? 10 : 1;
  const smallReward = ${condition}
    ? 1
    : params.smallReward == null || params.reward === "pool"
      ? rewardFor(pool, players, initialChances, difficulty, true, eyeEvery, subUnits > 1)
      : integer(params.smallReward, 10);`,
  );
  code = replaceOnce(
    code,
    "    bigMultiplier: 5,",
    `    bigMultiplier: ${condition} ? 2 : 5,`,
  );
  code = replaceOnce(
    code,
    `    ...(params.hint === "hide" ? { hint: /** @type {const} */ ("hide") } : {}),`,
    `    ...(params.hint === "hide" ? { hint: /** @type {const} */ ("hide") } : {}),
    ...(subUnits > 1 ? { subUnits, stochasticRound: 1 } : {}),`,
  );

  // 2. Saturation calibration in rewardFor for high initialChances (e.g. 99)
  code = replaceOnce(
    code,
    `export function rewardFor(/** @type {number} */ pool, /** @type {number} */ players, /** @type {number} */ chances, /** @type {Difficulty} */ difficulty, items = false, eyeEvery = EYE_EVERY) {
  const units = averageUnits(difficulty, items) * (items ? EYE_UNITS[eyeEvery] ?? 1 : 1);
  return Math.max(1, Math.floor((pool * POOL_TARGET) / (players * chances * units)));
}`,
    `const FISHPI_DECAY = /** @type {const} */ ({ easy: 0.003, normal: 0.005, tough: 0.011, hard: 0.005, hell: 0.011 });
function effectiveChances(/** @type {number} */ chances, /** @type {Difficulty} */ difficulty) {
  const d = FISHPI_DECAY[difficulty] ?? FISHPI_DECAY.normal;
  return (1 - Math.pow(1 - d, chances)) / d;
}
export function rewardFor(/** @type {number} */ pool, /** @type {number} */ players, /** @type {number} */ chances, /** @type {Difficulty} */ difficulty, items = false, eyeEvery = EYE_EVERY, saturated = false) {
  const units = averageUnits(difficulty, items) * (items ? EYE_UNITS[eyeEvery] ?? 1 : 1);
  const eff = saturated ? effectiveChances(chances, difficulty) : chances;
  return Math.max(1, Math.floor((pool * POOL_TARGET) / (players * eff * units)));
}`,
  );

  // 3. Deterministic stochastic rounding in percentOf(points, percent, roll)
  code = replaceOnce(
    code,
    `const percentOf = (/** @type {number} */ points, /** @type {number} */ percent) =>
  Math.floor(points / 100) * percent + Math.floor((points % 100) * percent / 100);`,
    `const percentOf = (/** @type {number} */ points, /** @type {number} */ percent, roll = -1) => {
  const q = Math.floor(points / 100) * percent + Math.floor((points % 100) * percent / 100);
  if (roll < 0) return q;
  const r = ((points % 100) * percent) % 100;
  return q + (roll < r ? 1 : 0);
};`,
  );

  // 4. Poison (5%) stochastic rounding + exempt copy
  code = replaceOnce(
    code,
    "  const lost = percentOf(player.points, POISON_PERCENT);",
    `  const lost = percentOf(
    player.points,
    POISON_PERCENT,
    game.rules.stochasticRound && player.points > 0
      ? randomOf(game.seed, \`poison:\${player.uid}:\${player.digs}\`)(0, 99)
      : -1,
  );`,
  );
  code = replaceOnce(
    code,
    "  return `；中毒扣掉 ${formatPoints(lost, step)}（5%），${player.poison ? `还要扣 ${player.poison} 次` : \"毒解了\"}`;",
    "  return lost === 0 ? `；中毒未扣分（5% 概率豁免），${player.poison ? `还要扣 ${player.poison} 次` : \"毒解了\"}` : `；中毒扣掉 ${formatPoints(lost, step)}（5%），${player.poison ? `还要扣 ${player.poison} 次` : \"毒解了\"}`;",
  );

  // 5. TNT & End Crystal stochastic rounding + dud copy
  code = replaceOnce(
    code,
    "        wanted = -percentOf(player.points, rules.tntPercent);",
    `        {
          const lost = percentOf(
            player.points,
            rules.tntPercent,
            rules.stochasticRound && player.points > 0
              ? randomOf(game.seed, \`tnt:\${cardId}:\${index}\`)(0, 99)
              : -1,
          );
          wanted = lost ? -lost : 0;
        }`,
  );
  code = replaceOnce(
    code,
    "        wanted = -percentOf(player.points, crystalPercent(rules));",
    `        {
          const lost = percentOf(
            player.points,
            crystalPercent(rules),
            rules.stochasticRound && player.points > 0
              ? randomOf(game.seed, \`crystal:\${cardId}:\${index}\`)(0, 99)
              : -1,
          );
          wanted = lost ? -lost : 0;
        }`,
  );
  code = replaceOnce(
    code,
    `  } else if (kind === "tnt" && !blockedTnt) {
    text = \`TNT！奖励 -\${formatPoints(-amount, game.rules.step)}（\${rules.tntPercent}%）\`;
  } else if (kind === "crystal" && !blockedTnt) {
    text = \`末影水晶爆炸！奖励 -\${formatPoints(-amount, game.rules.step)}（双倍，\${crystalPercent(rules)}%）\`;`,
    `  } else if (kind === "tnt" && !blockedTnt) {
    text = amount === 0 && player.points > 0 && rules.stochasticRound
      ? \`TNT 哑火了！惊险躲过扣分（\${rules.tntPercent}% 概率豁免）\`
      : \`TNT！奖励 -\${formatPoints(-amount, game.rules.step)}（\${rules.tntPercent}%）\`;
  } else if (kind === "crystal" && !blockedTnt) {
    text = amount === 0 && player.points > 0 && rules.stochasticRound
      ? \`末影水晶险些引爆！惊险躲过扣分（双倍，\${crystalPercent(rules)}% 概率豁免）\`
      : \`末影水晶爆炸！奖励 -\${formatPoints(-amount, game.rules.step)}（双倍，\${crystalPercent(rules)}%）\`;`,
  );

  // 6. Warden (50%) stochastic rounding + exempt copy
  code = replaceOnce(
    code,
    `      warden = percentOf(player.points, WARDEN_PERCENT);
      player.points -= warden;
      game.used -= warden;
      card.closed = true;
      card.finished = true;
      card.wokeBy = { uid: player.uid, name: player.name, amount: warden, at: now };
      if (warden > 0) player.trail?.push({ k: "warden", a: -warden, p: totalOf(player) });
      const lost = formatPoints(warden, game.rules.step);
      // 卡关了不用再说：卡上暗下来、写着监守者醒了（2026-11-12 用户）
      text += \`\${text ? "。" : ""}监守者被你吵醒了！\${warden > 0 ? \`它抢走了你待领取的一半（-\${lost}）\` : "好在你手上没有待领取的"}\`;`,
    `      const hadPoints = player.points > 0;
      warden = percentOf(
        player.points,
        WARDEN_PERCENT,
        rules.stochasticRound && hadPoints
          ? randomOf(game.seed, \`warden:\${card.id}:\${index}\`)(0, 99)
          : -1,
      );
      player.points -= warden;
      game.used -= warden;
      card.closed = true;
      card.finished = true;
      card.wokeBy = { uid: player.uid, name: player.name, amount: warden, at: now };
      if (warden > 0) player.trail?.push({ k: "warden", a: -warden, p: totalOf(player) });
      const lost = formatPoints(warden, game.rules.step);
      // 卡关了不用再说：卡上暗下来、写着监守者醒了（2026-11-12 用户）
      text += \`\${text ? "。" : ""}监守者被你吵醒了！\${warden > 0 ? \`它抢走了你待领取的一半（-\${lost}）\` : hadPoints ? "它扑了个空，你惊险躲过扣分（50% 概率豁免）" : "好在你手上没有待领取的"}\`;`,
  );

  // 7. Claim-time stochastic rounding from 0.1 FPC to integer FPC (zero overspend)
  code = replaceOnce(
    code,
    `export function claim(/** @type {Game} */ game, /** @type {Player} */ player, now = 0) {
  if (player.status !== "claimed") {
    player.status = "claimed";
    if (game.rules.items && now) player.activeAt = now;
    game.stats.claimed += 1;
    game.stats.claimedPoints += totalOf(player);
    if (game.top) game.top = topWith(game.top, player);
  }
  return totalOf(player);
}`,
    `export function claim(/** @type {Game} */ game, /** @type {Player} */ player, now = 0) {
  if (player.status !== "claimed") {
    const sub = game.rules.subUnits ?? 1;
    if (sub > 1) {
      const raw = totalOf(player);
      const r = raw % sub;
      let rolled = "exact";
      if (r > 0) {
        const roll = randomOf(game.seed, \`claim:\${player.uid}\`)(0, sub - 1);
        if (roll < r && budgetLeft(game) >= sub - r) {
          const add = sub - r;
          player.points += add;
          game.used += add;
          if (budgetLeft(game) === 0) game.over = true;
          rolled = "up";
        } else {
          let drop = r;
          const fromPoints = Math.min(player.points, drop);
          player.points -= fromPoints;
          drop -= fromPoints;
          if (drop > 0) player.chest = (player.chest ?? 0) - drop;
          game.used -= r;
          rolled = roll < r ? "capped" : "down";
        }
      }
      player.claimRound = { raw, settled: totalOf(player), rolled };
    }
    player.status = "claimed";
    if (game.rules.items && now) player.activeAt = now;
    game.stats.claimed += 1;
    game.stats.claimedPoints += totalOf(player);
    if (game.top) game.top = topWith(game.top, player);
  }
  return totalOf(player);
}`,
  );

  // 8. Ender chest: require at least 0.2 FPC in stochasticRound mode so half >= 0.1
  code = replaceOnce(
    code,
    '      if (player.points <= 0) return { ok: false, message: "手上还没有分，不用存进末影箱" };',
    `      if (player.points <= 0) return { ok: false, message: "手上还没有分，不用存进末影箱" };
      if (game.rules.stochasticRound && player.points < 2)
        return { ok: false, message: \`至少持有 \${formatPoints(2, game.rules.step)} 才能存进末影箱\` };`,
  );

  // 9. Creeper (20%) stochastic rounding in both online blast & idle drain
  code = replaceOnce(
    code,
    `  const lost = creeperLoss(game.rules, player.points);
  player.points -= lost;
  game.used -= lost;
  player.activeAt = now;
  if (lost > 0) player.trail?.push({ k: "creeper", a: -lost, p: totalOf(player) });
  return { ok: true, lost, text: \`苦力怕爆炸了！待领取的奖励 -\${formatPoints(lost, game.rules.step)}（\${CREEPER_PERCENT}%）\` };
}

/** 苦力怕炸一次扣多少：20% 向下取整；第 2 版的局至少 0.01（以前 0.04 以下扣 0，永远扣不完）。 */
function creeperLoss(/** @type {Rules} */ rules, /** @type {number} */ points) {
  const lost = percentOf(points, CREEPER_PERCENT);
  return (rules.items ?? 0) >= 2 && points > 0 ? Math.max(1, lost) : lost;
}`,
    `  const lost = creeperLoss(game, player);
  player.points -= lost;
  game.used -= lost;
  player.activeAt = now;
  if (lost > 0) player.trail?.push({ k: "creeper", a: -lost, p: totalOf(player) });
  return {
    ok: true,
    lost,
    text: lost === 0 && game.rules.stochasticRound
      ? \`苦力怕哑火了！惊险躲过扣分（\${CREEPER_PERCENT}% 概率豁免）\`
      : \`苦力怕爆炸了！待领取的奖励 -\${formatPoints(lost, game.rules.step)}（\${CREEPER_PERCENT}%）\`,
  };
}

/** 苦力怕炸一次扣多少：启用概率取整时按 20% 期望无偏扣；旧局保持原样。 */
function creeperLoss(/** @type {Game} */ game, /** @type {Player} */ player) {
  if (game.rules.stochasticRound) {
    if (player.points <= 0) return 0;
    player.creeperCount = (player.creeperCount ?? 0) + 1;
    return percentOf(
      player.points,
      CREEPER_PERCENT,
      randomOf(game.seed, \`creeper:\${player.uid}:\${player.creeperCount}\`)(0, 99),
    );
  }
  const lost = percentOf(player.points, CREEPER_PERCENT);
  return (game.rules.items ?? 0) >= 2 && player.points > 0 ? Math.max(1, lost) : lost;
}`,
  );
  code = replaceOnce(
    code,
    "    const each = creeperLoss(game.rules, player.points);",
    "    const each = creeperLoss(game, player);",
  );

  return code;
}

// Adapt room.mjs so new FishPi FPC games run internally at 0.1 FPC granularity
// and sign integer FPC vouchers after deterministic stochastic rounding on claim.
export function fishpiGameRoom(source) {
  let code = source.replaceAll("\r\n", "\n");
  code = replaceOnce(
    code,
    "  amountOf, claim, createGame, creeperBlast, dig, digBlocked, drainIdle, IDLE_EVERY_MS, idleDelayOf, idleNextAt,",
    "  amountOf, claim, createGame, creeperBlast, dig, digBlocked, drainIdle, formatPoints, IDLE_EVERY_MS, idleDelayOf, idleNextAt,",
  );
  code = replaceOnce(
    code,
    `    const pool = info.units?.pool ?? amountOf(info.pool);
    const step = info.step && info.step !== "0.01" ? info.step : null;
    const game = createGame({
      seed: this.tools.seed(),
      rules: { ...rulesOf(info.params ?? {}, pool), ...(step ? { step } : {}) },
      pool,`,
    `    const rawPool = info.units?.pool ?? amountOf(info.pool);
    const subUnits =
      info.points?.unit === "FPC" &&
      info.step === "1" &&
      info.params?.reward !== "${groupReward}"
        ? 10
        : 1;
    const pool = rawPool * subUnits;
    const step =
      subUnits === 10
        ? "0.1"
        : info.step && info.step !== "0.01"
          ? info.step
          : null;
    const rawParams = info.params ?? {};
    const params =
      subUnits === 10
        ? {
            ...rawParams,
            __fishpiSub: 10,
            ...(rawParams.reward === "price" && Number(rawParams.smallReward) > 0
              ? { smallReward: Number(rawParams.smallReward) * 10 }
              : {}),
          }
        : rawParams;
    const game = createGame({
      seed: this.tools.seed(),
      rules: { ...rulesOf(params, pool), ...(step ? { step } : {}) },
      pool,`,
  );
  code = replaceOnce(
    code,
    `    // 领的是手上加末影箱
    const points = claim(game, player, now);
    // ECDSA 每次签出来不一样：第一次签的存下来，再要还是这一张；同时绑定红包编号，防同毫秒跨红包复用
    const kept = /** @type {Player & { voucher?: string }} */ (player);
    // 已开放的旧站红包仍使用原判定器，只能接收 kd3。
    kept.voucher ??= await this.tools.sign({
      ...(info.points?.unit === "FPC" ? { hongbao: info.id } : {}),
      openedAt: game.openedAt, id: uid, points,
    });`,
    `    // 领的是手上加末影箱；0.1 FPC 模式已在 claim() 内按概率取整为整 10 单位
    const points = claim(game, player, now);
    const sub = game.rules.subUnits ?? 1;
    const voucherPoints = sub > 1 ? Math.round(points / sub) : points;
    if (voucherPoints <= 0) {
      if (first) {
        const { cards: _cards, ...meta } = game;
        await this.save(game, player, { game: meta, [\`player:\${uid}\`]: player }, now);
      }
      const raw = player.claimRound?.raw ?? 0;
      return {
        answer: {
          ok: false,
          message: raw > 0
            ? \`本局挖得 \${formatPoints(raw, game.rules.step)} FPC，尾数概率取整为 0 FPC，本局已结束\`
            : "手里还没有奖励，不用领取",
          me: this.me(info, game, player, now),
        },
        broadcast: first ? { type: "claim", name: player.name, points: 0, stats: game.stats } : null,
      };
    }
    // ECDSA 每次签出来不一样：第一次签的存下来，再要还是这一张；同时绑定红包编号，防同毫秒跨红包复用
    const kept = /** @type {Player & { voucher?: string }} */ (player);
    // 已开放的旧站红包仍使用原判定器，只能接收 kd3。
    kept.voucher ??= await this.tools.sign({
      ...(info.points?.unit === "FPC" ? { hongbao: info.id } : {}),
      openedAt: game.openedAt, id: uid, points: voucherPoints,
    });`,
  );
  return code;
}

// Allow the sender to enter and play their own FishPi mine when FISHPI_ALLOW_SELF=1.
export function fishpiGameWorker(source) {
  const code = source.replaceAll("\r\n", "\n");
  return replaceOnce(
    code,
    'if (info.points?.unit === "FPC" && !this.env.FISHPI_SELF_OID && info.sender && String(info.sender) === String(identity.sub))',
    'if (info.points?.unit === "FPC" && !this.env.FISHPI_SELF_OID && this.env.FISHPI_ALLOW_SELF !== "1" && info.sender && String(info.sender) === String(identity.sub))',
  );
}

export async function buildMineJudge(
  kddbRoot,
  page,
  privateKey,
  group = false,
) {
  const sourcePath = join(kddbRoot, "judge.js");
  const raw = await readFile(sourcePath, "utf8");
  const pagePattern = /page:\s*"https:\/\/hbweb-kddb\.lafi\.sh\/v3\/"/;
  if (!pagePattern.test(raw))
    throw new Error("KDDB_PAGE_PATCH_TARGET_NOT_FOUND");
  const keyPattern =
    /(k1:\s*\{\s*kty:\s*"EC",\s*crv:\s*"P-256",\s*x:\s*")[^"]+("\s*,\s*y:\s*")[^"]+("\s*,?\s*\})/;
  if (!keyPattern.test(raw)) throw new Error("KDDB_KEY_PATCH_TARGET_NOT_FOUND");
  // Self mode stays at 1 FPC. New group packets use the group test budget.
  const defaults = "total: { min: 5, default: 10000 }";
  const live = page === "https://hb.sn0w.icu/v3/";
  if (live && !raw.includes(defaults))
    throw new Error("KDDB_POOL_DEFAULT_NOT_FOUND");
  const source = live && group ? groupJudge(raw.replaceAll("\r\n", "\n")) : raw;
  const code = source
    .replace(
      defaults,
      live ? `total: { min: 1, default: ${group ? 500 : 1} }` : defaults,
    )
    .replace(pagePattern, `page: "${page}"`)
    .replace(keyPattern, `$1${privateKey.x}$2${privateKey.y}$3`);

  const openedAtIso = "2026-10-24T11:00:00+08:00";
  const openedAtMs = Date.parse(openedAtIso);
  const validAlpha = await signVoucher(
    privateKey,
    `kd4.hb-alpha.${openedAtMs}.10000.3.k1`,
  );
  const legacyKd3 = await signVoucher(
    privateKey,
    `kd3.${openedAtMs}.10000.3.k1`,
  );
  const wrongUser = await signVoucher(
    privateKey,
    `kd4.hb-alpha.${openedAtMs}.10001.3.k1`,
  );
  const tampered = validAlpha.replace(".10000.3.", ".10000.4.");
  const pointsUnit = { name: "鱼排积分", unit: "FPC", step: "1" };
  const tests = JSON.stringify(
    {
      params: {},
      tests: [
        {
          name: "kd4 凭证对得上：按 FPC 最小单位结算",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: validAlpha,
          expect: {
            add: 3,
            settle: true,
            settled: 3,
            message: "领取 3",
            announce: "领走了 3",
          },
        },
        {
          name: "同一毫秒不同活动 ID 的红包不能复用凭证",
          hongbao: {
            id: "hb-beta",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: validAlpha,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "这个红包的",
          },
        },
        {
          name: "有活动 ID 时拒绝降级使用 kd3 凭证",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: legacyKd3,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "缺少红包标识",
          },
        },
        {
          name: "跨用户凭证不能领取",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: wrongUser,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "不是你的",
          },
        },
        {
          name: "篡改签名的凭证被拒绝",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: tampered,
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "凭证核对不上",
          },
        },
        {
          name: "非凭证输入提示去游戏页领取",
          hongbao: {
            id: "hb-alpha",
            openedAt: openedAtIso,
            points: pointsUnit,
          },
          input: "dig 1 1",
          expect: {
            add: 0,
            settle: false,
            settled: null,
            messageIncludes: "请在矿洞夺宝里领取",
          },
        },
      ],
    },
    null,
    2,
  );
  return { code, tests };
}

// Test and publish through the actual Worker. This temporary session stays
// inside the service and is deleted even when validation fails.
export async function installMineJudge({
  db,
  apiWorker,
  origin,
  adminId,
  code,
  tests,
}) {
  const fingerprint = sha256Hex(code);
  // The self-tests sign new ECDSA samples on every start. Their signatures
  // change even for identical code and must not invalidate paid drafts.
  const current = await db
    .prepare(
      `SELECT f.n FROM judge_features f
       JOIN judges j ON j.id = f.judge_id
       JOIN judge_versions v ON v.judge_id = f.judge_id AND v.n = f.n
       WHERE f.judge_id = ?1 AND j.listed_at IS NOT NULL AND j.taken_down_at IS NULL
         AND v.passed = 1 AND v.withdrawn_at IS NULL
         AND v.fingerprint = ?2`,
    )
    .bind(FISHPI_MINE_JUDGE_ID, fingerprint)
    .first();
  if (current) return true;

  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO judges
          (id, author_id, name, description, code_public, listed_at, featurable, created_at, updated_at)
         VALUES (?1, ?2, '矿洞夺宝', '同一张地图一起挖矿，每人至多领取一次', 'always', NULL, 1, ?3, ?3)`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, adminId, now),
    db
      .prepare(
        "UPDATE judges SET listed_at = COALESCE(listed_at, ?1), code_public = 'always', featurable = 1, updated_at = MAX(updated_at, ?1) WHERE id = ?2",
      )
      .bind(now, FISHPI_MINE_JUDGE_ID),
  ]);

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(`hb.session-token.v1:${rawToken}`);
  const csrfToken = randomBytes(24).toString("base64url");
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, created_at, last_seen_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
    )
    .bind(tokenHash, adminId, csrfToken, now + 600_000, now)
    .run();

  let deployedN = null;
  const port = new URL(origin).port;
  const cookie =
    port && port !== "4215" ? `hb_session_fishpi_${port}` : "hb_session_fishpi";
  try {
    const response = await apiWorker.fetch(`${origin}/api/judge/check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: `${cookie}=${rawToken}`,
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        code,
        tests,
        judge: { id: FISHPI_MINE_JUDGE_ID },
      }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`MINE_JUDGE_DEPLOY_HTTP_${response.status}`);
    const payload = JSON.parse(text);
    if (!payload.check?.passed) throw new Error(`MINE_JUDGE_TESTS_FAILED`);
    const ver = await db
      .prepare(
        "SELECT n FROM judge_versions WHERE judge_id = ?1 AND fingerprint = ?2 AND passed = 1 ORDER BY n DESC LIMIT 1",
      )
      .bind(FISHPI_MINE_JUDGE_ID, fingerprint)
      .first();
    if (!ver?.n) throw new Error("MINE_JUDGE_VERSION_NOT_RECORDED");
    deployedN = ver.n;
  } finally {
    await db
      .prepare("DELETE FROM sessions WHERE token_hash = ?1")
      .bind(tokenHash)
      .run();
  }

  const featureAt = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at)
         VALUES (?1, ?2, 0, ?3, ?4, ?4)
         ON CONFLICT(judge_id) DO UPDATE SET n = excluded.n, updated_at = MAX(updated_at, excluded.updated_at)`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, deployedN, adminId, featureAt),
    db
      .prepare(
        `INSERT INTO judge_stats (judge_id, hongbao, judged, claimed, last_opened_at, public_n, refreshed_at)
         VALUES (?1, 0, 0, 0, NULL, ?2, ?3)
         ON CONFLICT(judge_id) DO UPDATE SET public_n = excluded.public_n, refreshed_at = excluded.refreshed_at`,
      )
      .bind(FISHPI_MINE_JUDGE_ID, deployedN, featureAt),
  ]);
  return true;
}
