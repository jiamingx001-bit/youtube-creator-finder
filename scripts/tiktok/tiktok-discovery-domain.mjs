const domainProfiles = [
  {
    match: /\b(roblox|blox|grow a garden|brookhaven|blox fruits|mm2|murder mystery|dress to impress)\b/i,
    category: "game",
    targetType: "Roblox/game creators",
    positiveEvidence: [
      "visible gameplay, game UI, avatars, maps, roleplay scenes, tutorials, updates, challenges, edits, or game community jokes",
      "captions, hashtags, comments, or account bio consistently mention the game, not only one opportunistic hashtag",
      "audience questions discuss game names, gameplay, updates, codes, maps, items, avatars, or how to join/play",
    ],
    negativeEvidence: [
      "unrelated lifestyle, brand, shop, finance, or product content using game hashtags only for reach",
      "gray-market virtual currency transfer, account selling, boosting, or suspicious giveaway funnels",
      "content is about another game category with weak audience overlap unless the campaign is broad gaming",
    ],
    creatorTypes: [
      "amateur gameplay account",
      "roleplay/story creator",
      "game tutorial creator",
      "gaming streamer",
      "professional game edit account",
    ],
    riskFocus: "platform compliance, minor-safety, copyright music, unofficial currency/service claims, scam-like funnels",
  },
  {
    match: /\b(cat|cats|kitten|kittens|kitty|pet|pets|meow|neko|gato|gatos)\b/i,
    category: "pet",
    targetType: "cat/pet creators",
    positiveEvidence: [
      "cats or kittens are visibly the main subject across frames, thumbnails, captions, and recent videos",
      "content shows cat daily life, funny behavior, care, rescue, grooming, feeding, toys, or pet-owner interaction",
      "audience comments ask about the cat, breed, age, care, products, cuteness, behavior, or pet routines",
    ],
    negativeEvidence: [
      "generic animal reposts with no stable creator identity or unclear ownership",
      "pet hashtags attached to unrelated lifestyle, shop, meme, or AI/slideshow content",
      "unsafe animal handling, distress, neglect, misleading medical claims, or suspicious pet sales",
    ],
    creatorTypes: [
      "amateur pet owner",
      "cat-focused personal account",
      "pet care educator",
      "rescue/shelter account",
      "pet product reviewer",
    ],
    riskFocus: "animal welfare, repost/ownership uncertainty, medical misinformation, product-claim safety",
  },
  {
    match: /\b(fitness|gym|workout|yoga|pilates|running|bodybuilding|weight loss|diet)\b/i,
    category: "fitness",
    targetType: "fitness/wellness creators",
    positiveEvidence: [
      "workouts, exercise demonstrations, progress logs, gym scenes, routines, coaching, or wellness tips",
      "captions and comments discuss training goals, equipment, form, consistency, weight loss, or health habits",
      "account has repeatable content formats and a credible personal or coaching identity",
    ],
    negativeEvidence: [
      "unsafe exercise advice, unrealistic body claims, supplement-heavy sales funnels, or medical claims",
      "generic thirst-trap/lifestyle content with only occasional fitness tags",
      "reposted clips without creator identity or coaching credibility",
    ],
    creatorTypes: ["amateur transformation account", "coach", "gym creator", "wellness educator", "sports creator"],
    riskFocus: "health claims, body-image sensitivity, supplement claims, unsafe movements",
  },
  {
    match: /\b(beauty|makeup|skincare|cosmetic|hair|nail|fashion|outfit|ootd)\b/i,
    category: "beauty_fashion",
    targetType: "beauty/fashion creators",
    positiveEvidence: [
      "makeup, skincare, hair, nails, styling, outfit checks, GRWM, product trials, or before/after routines",
      "comments ask for product names, shades, links, routines, skin type, styling details, or purchase channels",
      "creator has clear visual taste, repeatable formats, and audience trust around appearance/product choices",
    ],
    negativeEvidence: [
      "unsubstantiated medical/skin claims, heavy filters hiding product effect, counterfeit products, or unsafe procedures",
      "unrelated lifestyle content with beauty hashtags only",
      "content is mainly shop reposts without creator trust",
    ],
    creatorTypes: ["amateur GRWM creator", "beauty reviewer", "fashion stylist", "shop/brand account", "professional influencer"],
    riskFocus: "medical claims, filter disclosure, counterfeit goods, age-sensitive beauty messaging",
  },
  {
    match: /\b(food|cooking|recipe|restaurant|cafe|coffee|baking|snack|eat|street food)\b/i,
    category: "food",
    targetType: "food creators",
    positiveEvidence: [
      "food preparation, restaurant visits, recipes, reviews, tasting, cafe scenes, or grocery/snack content",
      "comments ask about recipe steps, price, location, ingredients, taste, menu, or where to buy",
      "content has appetite appeal, clear food visuals, and repeatable food-review or cooking formats",
    ],
    negativeEvidence: [
      "unrelated lifestyle content with food hashtags only",
      "unsafe food handling, misleading health/diet claims, or undisclosed restaurant ads",
      "low-originality repost compilations without local audience trust",
    ],
    creatorTypes: ["home cook", "restaurant reviewer", "food vlogger", "cafe creator", "snack reviewer"],
    riskFocus: "food safety, health claims, undisclosed ads, location accuracy",
  },
];

export function buildDiscoveryTarget({ keyword, region = "", category = "" } = {}) {
  const rawKeyword = String(keyword || "roblox").trim();
  const matched = domainProfiles.find((profile) => profile.match.test(rawKeyword));
  const profile =
    matched ||
    {
      category: category || "generic",
      targetType: `${rawKeyword} niche creators`,
      positiveEvidence: [
        `visible or textual evidence that recent content is about "${rawKeyword}"`,
        "consistent captions, hashtags, account bio, comments, or visual scenes connected to the keyword",
        "audience comments show genuine interest in the keyword topic, not only generic engagement",
      ],
      negativeEvidence: [
        "keyword appears only as a reach hashtag while the actual video topic is unrelated",
        "account is mainly shop, repost, spam, giveaway, or unrelated lifestyle content",
        "recent videos do not show a repeatable audience or content pattern around the keyword",
      ],
      creatorTypes: [
        "amateur personal account",
        "topic-focused niche creator",
        "professional creator",
        "brand/shop account",
        "repost/aggregation account",
      ],
      riskFocus: "topic mismatch, spam, reposting, misleading claims, brand-safety issues",
    };

  return {
    keyword: rawKeyword,
    region,
    category: category || profile.category,
    targetType: profile.targetType,
    positiveEvidence: profile.positiveEvidence,
    negativeEvidence: profile.negativeEvidence,
    creatorTypes: profile.creatorTypes,
    riskFocus: profile.riskFocus,
  };
}

export function formatDiscoveryTarget(target) {
  return [
    `Keyword: ${target.keyword}`,
    `Target region/search market: ${target.region || "not specified"}`,
    `Inferred category: ${target.category}`,
    `Target creator type: ${target.targetType}`,
    `Positive evidence: ${target.positiveEvidence.join("; ")}`,
    `Negative evidence: ${target.negativeEvidence.join("; ")}`,
    `Expected creator archetypes: ${target.creatorTypes.join("; ")}`,
    `Risk focus: ${target.riskFocus}`,
  ].join("\n");
}
