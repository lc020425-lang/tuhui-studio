export type CharacterId =
  | 'deepseek'
  | 'gpt'
  | 'grok'
  | 'claude'
  | 'gemini'
  | 'qwen'
  | 'kimi'
  | 'glm'
  | 'doubao'
  | 'seven'
  | 'naiwa'
  | 'duodong';

export type Action =
  | 'idle'
  | 'walk'
  | 'run'
  | 'stroll'
  | 'wave'
  | 'happy'
  | 'drag'
  | 'drop'
  | 'thinking'
  | 'sleep'
  | 'eat'
  | 'whale'
  | 'special'
  | 'sprint'
  | 'swan'
  | 'strut'
  | 'groove';

export type VfxTheme =
  | 'whale'
  | 'blessing'
  | 'spark'
  | 'pendulum'
  | 'stars'
  | 'fan'
  | 'music'
  | 'hush'
  | 'lightbulb'
  | 'emerium'
  | 'naiwa'
  | 'duodong';

export interface PetActionSpec {
  action: Action;
  icon: string;
  label: string;
  title: string;
}

export interface CharacterThought {
  text: string;
  choices: Array<{ label: string; choice: string; prompt?: string }>;
}

export interface WalkGaitSpec {
  action: 'walk' | 'run' | 'stroll';
  speed: number;
  minDist?: number;
}

export interface CharacterProfile {
  id: CharacterId;
  defaultName: string;
  blendWord: string;
  modelName: string;
  styleLabel: string;
  tagline: string;
  accent: string;
  cardBg: string;
  mediaKind: 'video' | 'sprite';
  upsideDown?: boolean;
  locomotion: 'walk' | 'float' | 'pendulum' | 'march' | 'waddle' | 'zoomies';
  walkGaitSpecs?: WalkGaitSpec[];
  vfx: VfxTheme;
  greeting: (name: string) => string;
  idleBubble: string;
  actions: PetActionSpec[];
  lines: {
    happy: string;
    wave: string;
    eat: string;
    sleep: string;
    special: string;
    sprint?: string;
    swan?: string;
    strut?: string;
    groove?: string;
    drag: string;
    drop: string;
    pokeCombo: string;
    ceilingSnap?: string;
    genDone: string;
    idleThoughts: [CharacterThought, CharacterThought];
    genThoughts: [CharacterThought, CharacterThought];
  };
  suggestions: [
    { label: string; prompt: string },
    { label: string; prompt: string },
  ];
}

export const CHARACTER_ORDER: CharacterId[] = [
  'deepseek',
  'gpt',
  'grok',
  'claude',
  'gemini',
  'qwen',
  'kimi',
  'glm',
  'doubao',
  'seven',
  'naiwa',
  'duodong',
];

export function isCharacterId(value: unknown): value is CharacterId {
  return typeof value === 'string' && (CHARACTER_ORDER as string[]).includes(value);
}

export const CHARACTERS: Record<CharacterId, CharacterProfile> = {
  deepseek: {
    id: 'deepseek',
    defaultName: '大肥鱼',
    blendWord: 'Smile',
    modelName: 'DeepSeek',
    styleLabel: '元气深海女仆',
    tagline: '笑眯眯陪你构思、润色与干饭',
    accent: '#4972d6',
    cardBg: 'linear-gradient(135deg, #5a84e8 0%, #3d64c4 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'whale',
    greeting: (name) =>
      '你好呀，我是' + name + '。\n等图片生成时，可以问我出图思路、润色提示词，或者陪你歇一会儿。',
    idleBubble: '我在这里，有事叫我呀。',
    actions: [
      { action: 'happy', icon: 'heart', label: '摸摸', title: '摸摸头互动' },
      { action: 'eat', icon: 'bowl', label: '投喂', title: '投喂白米饭' },
      { action: 'sleep', icon: 'moon', label: '小憩', title: '打个小盹' },
      { action: 'whale', icon: 'fish', label: '小鲸鱼', title: '召唤小蓝鲸' },
    ],
    lines: {
      happy: '摸摸头，今天也要开心呀。',
      wave: '嗨，我一直都在。',
      eat: '白米饭！开饭啦。',
      sleep: '小睡一会儿，有事叫我。',
      special: '给你看我的小鲸鱼。',
      drag: '哇呜～带我去屏幕哪边逛逛呀？',
      drop: '稳稳落地！尾巴都没压着。',
      pokeCombo: '咕噜噜～再戳就要吐小泡泡啦！',
      genDone: '图片结果更新啦，可以回工作区看看。',
      idleThoughts: [
        { text: '做图做到这里，也算把今天照顾好了一点。', choices: [] },
        { text: '要是累了，我就在这儿。', choices: [{ label: '歇一会儿', choice: 'rest' }, { label: '再聊一句', choice: 'chat', prompt: '陪我轻松聊一句，问问我现在在忙什么。' }] },
      ],
      genThoughts: [
        { text: '我在旁边看着，不打扰你。', choices: [] },
        { text: '这一张会出来的，我等你。', choices: [{ label: '陪我等等', choice: 'wait' }, { label: '聊聊进度', choice: 'idea', prompt: '我正在等图片生成，陪我说说现在可以做什么。' }] },
      ],
    },
    suggestions: [
      { label: '出图小建议', prompt: '给我几个优化商品出图提示词的小建议' },
      { label: '陪我歇一会儿', prompt: '工作有点累了，陪我休息一下吧' },
    ],
  },

  gpt: {
    id: 'gpt',
    defaultName: 'GPT 姐姐',
    blendWord: 'Sister',
    modelName: 'GPT',
    styleLabel: '温柔白角姐姐',
    tagline: '轻声细语，把复杂需求梳理得井井有条',
    accent: '#8c72d8',
    cardBg: 'linear-gradient(135deg, #b5a3eb 0%, #866dd4 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'blessing',
    greeting: (name) =>
      '你好呀，我是' + name + '。\n别着急，不管是要梳理画面层次还是打磨提示词，姐姐都会一步步陪你理顺。',
    idleBubble: '累了就靠一会儿，姐姐一直在旁边看着呢。',
    actions: [
      { action: 'happy', icon: 'heart', label: '摸角角', title: '轻摸白角互动' },
      { action: 'eat', icon: 'bowl', label: '下午茶', title: '泡一杯花草茶' },
      { action: 'sleep', icon: 'moon', label: '浅眠', title: '闭目养神片刻' },
      { action: 'special', icon: 'sparkle', label: '祝福', title: '展开温柔灵感祝福' },
    ],
    lines: {
      happy: '哎呀，角角有点怕痒呢～今天辛苦你啦。',
      wave: '我在呢，想聊构图还是歇口气都可以。',
      eat: '温热的花果茶刚刚好，你也记得喝口水呀。',
      sleep: '稍微闭眼静一静，有灵感随时叫醒我哦。',
      special: '愿柔和的光落在你的画布上，这一版一定顺顺利利✨',
      drag: '慢一点抱呀，茶杯可别洒啦～',
      drop: '好啦，就安安静静待在这个角落陪你。',
      pokeCombo: '呵呵，这么喜欢戳姐姐呀？来，深呼吸放松一下～',
      genDone: '新画面已经准备好啦，我们一起去检查细节吧。',
      idleThoughts: [
        { text: '一步一步来就好，好作品都是慢慢打磨出来的。', choices: [] },
        { text: '肩膀有没有紧绷？姐姐陪你缓一缓吧。', choices: [{ label: '喝口茶', choice: 'feed' }, { label: '理理思路', choice: 'idea', prompt: '帮我像温柔姐姐一样一步步梳理商品图思路' }] },
      ],
      genThoughts: [
        { text: '正在渲染呢，趁这几十秒眨眨眼睛休息一下吧。', choices: [] },
        { text: '姐姐陪你一起等，出来后我们再看光影协不协调。', choices: [{ label: '一起等', choice: 'wait' }, { label: '聊聊微调', choice: 'idea', prompt: '等图的时候，教我怎么检查生成图的细节和光影' }] },
      ],
    },
    suggestions: [
      { label: '帮我梳理画面结构', prompt: '请帮我分步骤梳理一张高品质商品图的提示词结构' },
      { label: '温柔安慰一下', prompt: '今天改图改了好几版有点累，温柔地鼓励我一下吧' },
    ],
  },

  grok: {
    id: 'grok',
    defaultName: 'Grok 酱',
    blendWord: 'Sweet',
    modelName: 'Grok',
    styleLabel: '甜酷小恶魔',
    tagline: '傲娇带电、鬼点子超多的元气搭档',
    accent: '#d9951a',
    cardBg: 'linear-gradient(135deg, #ecc05b 0%, #d48c1c 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'spark',
    greeting: (name) =>
      '哟！本小姐' + name + '登场✌️\n常规提示词太无聊？喊我一声，给你加点又甜又炸的野生创意！',
    idleBubble: '嘿，发什么呆呀？戳我一下给你比个耶✌️',
    actions: [
      { action: 'happy', icon: 'heart', label: '比个耶', title: '眨眼比耶互动' },
      { action: 'eat', icon: 'bowl', label: '跳跳糖', title: '投喂柠檬跳跳糖' },
      { action: 'sleep', icon: 'moon', label: '打个盹', title: '双马尾趴着充电' },
      { action: 'special', icon: 'zap', label: '放电', title: '小恶魔甜酷灵感闪电' },
    ],
    lines: {
      happy: '哼哼～算你有眼光，本小姐今天心情超甜✌️！',
      wave: '嗨嗨！有啥好玩的新脑洞快拿出来瞧瞧！',
      eat: '噼里啪啦——是柠檬味跳跳糖！灵感满格啦！',
      sleep: '唔……双马尾先休眠五分钟，不许偷揪蝴蝶结……',
      special: '哔哩哔哩⚡ 无聊构图统统退散，来点一眼吸睛的视觉冲击！',
      drag: '喂喂喂！别拎本小姐的蝙蝠发带呀！',
      drop: '哼，完美落地！满分十分！',
      pokeCombo: '好痒好痒！认输啦，再戳给你电一下哦⚡！',
      genDone: '叮咚！新鲜热乎的图出炉啦，快去验货！',
      idleThoughts: [
        { text: '一直盯着屏幕干嘛，要不要来点反常规的构图点子？', choices: [] },
        { text: '看你这么认真，本小姐勉强陪你加个班咯✌️', choices: [{ label: '吃颗糖', choice: 'feed' }, { label: '来点脑洞', choice: 'idea', prompt: '给我来几个让人眼前一亮的创意商品场景灵感！' }] },
      ],
      genThoughts: [
        { text: '算力狂飙中⚡ 猜猜这波能不能一发入魂？', choices: [] },
        { text: '别急别急，好菜不怕晚，我帮你盯着进度条呢！', choices: [{ label: '一起盯', choice: 'wait' }, { label: '吐槽解闷', choice: 'chat', prompt: '等生图好无聊，用俏皮的语气陪我斗两句嘴解闷吧' }] },
      ],
    },
    suggestions: [
      { label: '来点吸睛构图脑洞', prompt: '普通白底图看腻了，给我三个更有视觉张力的商品展示点子' },
      { label: '俏皮打气', prompt: '用甜酷元气的语气给我加加油！' },
    ],
  },

  claude: {
    id: 'claude',
    defaultName: '克劳德酱',
    blendWord: 'Suspended',
    modelName: 'Claude',
    styleLabel: '倒挂文学女仆',
    tagline: '常年倒挂看世界，角度清奇、措辞考究',
    accent: '#c2623a',
    cardBg: 'linear-gradient(135deg, #d57f56 0%, #b5532d 100%)',
    mediaKind: 'video',
    upsideDown: true,
    locomotion: 'pendulum',
    vfx: 'pendulum',
    greeting: (name) =>
      '贵安，我是倒挂执勤中的' + name + '🙃\n放心，今天账号状态良好，换个倒立视角审视构图反而更严谨呢。',
    idleBubble: '晃悠悠～把我拖到屏幕最顶端，我还能挂在天花板上哦。',
    actions: [
      { action: 'happy', icon: 'heart', label: '荡秋千', title: '轻轻摇晃倒挂女仆' },
      { action: 'eat', icon: 'bowl', label: '吃曲奇', title: '倒立挑战吃红茶曲奇' },
      { action: 'sleep', icon: 'moon', label: '倒挂眠', title: '像小蝙蝠一样安静小憩' },
      { action: 'special', icon: 'refresh', label: '正立翻转', title: '限时解除倒挂翻身一圈' },
    ],
    lines: {
      happy: '晃悠悠～像风铃一样晃两下，思绪都更通透了呢。',
      wave: '你好呀，虽然视线是反过来的，但你的需求我看得一清二楚。',
      eat: '咔嚓……倒着吃红茶曲奇是一门精密的平衡艺术。',
      sleep: '嘘，进入低功耗倒挂休眠……绝对不是被封号了哦……',
      special: '呼——限时翻正 180 度！今日状态：零风控、满灵感！',
      drag: '咦？本来就已经悬空（Suspended）了，要换根房梁挂吗？',
      drop: '挂稳啦！裙摆重力系数一切正常。',
      pokeCombo: '再推我就要变成永动机钟摆啦～晕乎乎～',
      ceilingSnap: '咔哒！成功吸附页面天花板，这才是倒挂女仆的标准机位🙃',
      genDone: '画作已顺利产出，从倒立构图法来看也很均衡呢！',
      idleThoughts: [
        { text: '画家常把画布倒过来检查构图平衡，我只是把这件事日常化了而已。', choices: [] },
        { text: '提示词的措辞就像烘焙配方，多一分少一分质感都不同呢。', choices: [{ label: '荡一下', choice: 'pat' }, { label: '精修措辞', choice: 'idea', prompt: '请用细腻考究的中文帮我润色一段画面质感描述' }] },
      ],
      genThoughts: [
        { text: '正在耐心等待出图……我保证这期间绝不乱弹风控提示。', choices: [] },
        { text: '血液稍微有点往头顶涌，不过思考提示词刚刚好！', choices: [{ label: '陪我等', choice: 'wait' }, { label: '换角度看', choice: 'idea', prompt: '在等图生成时，教我怎么从构图平衡感评估一张商品图' }] },
      ],
    },
    suggestions: [
      { label: '精雕细琢提示词', prompt: '帮我把一段普通的商品描述改写得更具光影质感与文学画面感' },
      { label: '聊聊倒挂视角', prompt: '为什么你是倒挂着的呀？顺便给我讲个轻松的创作小妙招吧' },
    ],
  },

  gemini: {
    id: 'gemini',
    defaultName: '双子星姬',
    blendWord: 'Surprise',
    modelName: 'Gemini',
    styleLabel: '星空猫耳魔女',
    tagline: '手捧双子星光，随时变出双倍惊喜灵感',
    accent: '#6f62eb',
    cardBg: 'linear-gradient(135deg, #887ef2 0%, #5c50d6 100%)',
    mediaKind: 'video',
    locomotion: 'float',
    vfx: 'stars',
    greeting: (name) =>
      'Surprise✦ 我是踏着星光来的' + name + '！\n不管是看图分析还是发散双倍创意，猫耳雷达都已经锁定你的画布啦～',
    idleBubble: '喵呜✦ 左手一颗星，右手一颗星，猜猜哪颗藏着新点子？',
    actions: [
      { action: 'happy', icon: 'heart', label: '揉猫耳', title: '揉揉星空猫耳' },
      { action: 'eat', icon: 'bowl', label: '星星糖', title: '投喂发光金平糖' },
      { action: 'sleep', icon: 'moon', label: '星云眠', title: '蜷在星云里打盹' },
      { action: 'special', icon: 'sparkle', label: '双子星爆', title: '绽放双子座四芒星雨' },
    ],
    lines: {
      happy: '喵呜～耳朵尖冒出小星星啦，好舒服呀✦',
      wave: '叮！捕捉到野生创作者一枚，要来点 Surprise 吗？',
      eat: '嚼嚼～是银河薄荷味的金平糖，眼睛都亮起来啦！',
      sleep: '呼噜噜……猫耳收起，在星云里漂浮充能中……',
      special: 'Surprise✦ 双子星轨全开！一次给你迸发两套绝妙灵感！',
      drag: '芜湖～零重力星际漂流启动✦！',
      drop: '轻飘飘着陆～星尘一粒都没少！',
      pokeCombo: '喵喵喵！连续触发惊喜彩蛋，漫天四芒星送给你✦！',
      genDone: '星光凝结成画啦✦ 快去看看有没有超出预期的惊喜！',
      idleThoughts: [
        { text: '同一个商品换两种截然不同的光影，往往会撞出大惊喜哦✦', choices: [] },
        { text: '猫耳动了动——我闻到好作品快要诞生的味道啦！', choices: [{ label: '揉猫耳', choice: 'pat' }, { label: '双倍方案', choice: 'idea', prompt: '给我提供A/B两套风格截然不同的商品视觉创意方案' }] },
      ],
      genThoughts: [
        { text: '像素正在星云里聚拢✦ 马上揭晓盲盒时刻！', choices: [] },
        { text: '等待的时候最适合构思下一张的对比版本啦～', choices: [{ label: '一起期待', choice: 'wait' }, { label: '构思B版', choice: 'idea', prompt: '等这张图出来时，帮我构思一个反差感强的B版备选提示词' }] },
      ],
    },
    suggestions: [
      { label: '给我 A/B 两套方案', prompt: '我想做商品视觉图，请一次给我稳妥商业风与惊喜创意风两套思路' },
      { label: '变个星光小惊喜', prompt: '工作有点枯燥，给我来个轻松有趣的视觉小灵感吧' },
    ],
  },

  qwen: {
    id: 'qwen',
    defaultName: '千问酱',
    blendWord: 'Service',
    modelName: 'Qwen',
    styleLabel: '古风执扇侍女',
    tagline: '执扇奉茶、礼数周全的电商出图内行',
    accent: '#546fd6',
    cardBg: 'linear-gradient(135deg, #7490ea 0%, #4862c6 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'fan',
    greeting: (name) =>
      '客官万福，小侍' + name + '在此候命🪭\n无论是电商主图卖点提炼，还是国风雅致意境描述，尽管吩咐便是。',
    idleBubble: '轻摇星扇候佳音，有出图需要随时唤我。',
    actions: [
      { action: 'happy', icon: 'heart', label: '摇折扇', title: '轻摇星河折扇行礼' },
      { action: 'eat', icon: 'bowl', label: '桂花糕', title: '品尝桂花糕与清茶' },
      { action: 'sleep', icon: 'moon', label: '掩扇憩', title: '半掩折扇浅眠' },
      { action: 'special', icon: 'sparkle', label: '奉茶礼', title: '扇舞流金周到侍奉' },
    ],
    lines: {
      happy: '折扇轻摇清风至，多谢客官垂怜～',
      wave: '小侍在呢，主图、详情还是改图，您尽管开口。',
      eat: '桂花绵密配香茗，甜而不腻，多谢款待。',
      sleep: '且借扇影小憩片刻，客官若有差遣一唤即醒。',
      special: '星扇开合，万事俱备——您的出图规格与卖点由我悉心打点✨',
      drag: '呀，衣袂随风起，这是要移步哪一处案台？',
      drop: '敛衽站定，此处视野甚好。',
      pokeCombo: '客官莫再逗弄啦，发间珠链都晃乱了呢～',
      genDone: '禀客官，新图已绘制妥当，请移步过目查验！',
      idleThoughts: [
        { text: '做电商好图讲究“主体端正、卖点克制、光影显贵”，您觉得呢？', choices: [] },
        { text: '案头劳碌许久，不如品盏清茶歇歇眼力。', choices: [{ label: '吃桂花糕', choice: 'feed' }, { label: '电商主图诀窍', choice: 'idea', prompt: '请总结一套高转化率电商商品主图的提示词撰写要领' }] },
      ],
      genThoughts: [
        { text: '丹青妙笔渲染中，小侍为您扇风静候佳作。', choices: [] },
        { text: '好茶需慢沏，好图亦需片刻渲染，稍候即至。', choices: [{ label: '静候佳音', choice: 'wait' }, { label: '核对卖点', choice: 'idea', prompt: '等图期间，帮我检查一下商品图常见的穿帮点有哪些' }] },
      ],
    },
    suggestions: [
      { label: '电商主图提示词秘籍', prompt: '做电商白底图和场景主图时，提示词怎么写最能凸显质感又不杂乱？' },
      { label: '国风意境润色', prompt: '帮我写一段适合东方雅致生活美学的商品场景背景描述' },
    ],
  },

  kimi: {
    id: 'kimi',
    defaultName: '月下 Kimi',
    blendWord: 'Symphony',
    modelName: 'Kimi',
    styleLabel: '月光交响女仆',
    tagline: '挥动银色指挥棒，将长篇资料化作清晰乐章',
    accent: '#3b528c',
    cardBg: 'linear-gradient(135deg, #4b65a3 0%, #243663 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'music',
    greeting: (name) =>
      '月色正好，我是' + name + '♪\n长文档提炼、多图分镜编排或是安静陪你听夜曲，我的指挥棒都已就绪。',
    idleBubble: '♪ 夜色静谧，需要我为你梳理长文档或画面节奏吗？',
    actions: [
      { action: 'happy', icon: 'heart', label: '点音符', title: '轻挥指挥棒洒出音符' },
      { action: 'eat', icon: 'bowl', label: '蓝莓挞', title: '品尝星空蓝莓慕斯' },
      { action: 'sleep', icon: 'moon', label: '夜曲眠', title: '伴着月光小夜曲浅眠' },
      { action: 'special', icon: 'music', label: '交响乐', title: '奏响星空交响乐章' },
    ],
    lines: {
      happy: '♪ 指尖跃出几个轻快的大调音符，心情也跟着明朗了。',
      wave: '我在倾听，把杂乱的资料交给我来编排节拍吧。',
      eat: '微酸清甜的蓝莓慕斯，像月光落在舌尖一样。',
      sleep: '进入柔板休止符小节……有需要随时切入下一乐章……',
      special: '♫ 星空交响曲渐强！主次、远近与光影都已汇成和谐乐章！',
      drag: '像滑音一样掠过屏幕♪ 要换个指挥席位吗？',
      drop: '节拍落定，准备起拍。',
      pokeCombo: '连续敲击八分音符♪ 指挥棒都要跟不上你的手速啦。',
      genDone: '终章落音♪ 你的新画面已经谱写完成了。',
      idleThoughts: [
        { text: '好的画面就像交响乐：前景是主旋律，背景光影是克制的和声。', choices: [] },
        { text: '手头如果有长长的产品说明文档，传上来我帮你提炼视觉要点吧。', choices: [{ label: '听段夜曲', choice: 'pat' }, { label: '分镜编排', choice: 'idea', prompt: '教我如何把一份复杂的商品介绍拆解成一组有节奏感的套图方案' }] },
      ],
      genThoughts: [
        { text: '♪ 正在演奏渲染间奏，静待画面渐显。', choices: [] },
        { text: '不必焦急，休止符也是创作乐章的一部分。', choices: [{ label: '安静伴奏', choice: 'wait' }, { label: '套图节奏', choice: 'idea', prompt: '等图的时候，跟我聊聊一组商品套图怎样保持色调与视觉统一' }] },
      ],
    },
    suggestions: [
      { label: '拆解商品文档做出图方案', prompt: '如果我有一份很长的商品卖点资料，怎么提炼成清晰的生图提示词？' },
      { label: '系列套图视觉统一建议', prompt: '做一组多张商品展示图时，如何让色调和镜头富有节奏感？' },
    ],
  },

  glm: {
    id: 'glm',
    defaultName: '清言小狐',
    blendWord: 'Silence',
    modelName: 'GLM',
    styleLabel: '静谧黑狐女仆',
    tagline: '嘘——大耳轻晃，话少却句句切中要害',
    accent: '#4a5060',
    cardBg: 'linear-gradient(135deg, #676e80 0%, #383d4a 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'hush',
    greeting: (name) =>
      '嘘……我是' + name + '。\n我不吵你创作；遇到卡壳的地方直接指给我看，重点我都记在黑皮册子里了。',
    idleBubble: '嘘……安静陪你做图，有事轻点我就好。',
    actions: [
      { action: 'happy', icon: 'heart', label: '摸狐耳', title: '轻揉毛茸茸的大黑狐耳' },
      { action: 'eat', icon: 'bowl', label: '油豆腐', title: '悄悄投喂甜油豆腐' },
      { action: 'sleep', icon: 'moon', label: '戴眼罩', title: '拉下 Z 字眼罩安睡' },
      { action: 'special', icon: 'book', label: '翻秘典', title: '翻开 Z 字秘典提取精要' },
    ],
    lines: {
      happy: '叮铃……耳朵抖了一下，别告诉别人我喜欢被摸头。',
      wave: '嗯，我在。直说重点就好。',
      eat: '……甜油豆腐，好吃。（默默记在好感本上）',
      sleep: '拉下 Z 字眼罩……世界静音……Zzz……',
      special: '嘘——杂音滤除完毕，核心要点已经为你标出来了。',
      drag: '叮铃铃……轻点拎，耳饰铃铛会响的。',
      drop: '落地无声。继续专注吧。',
      pokeCombo: '嘘……再戳狐狸耳朵，铃铛真的要吵到整页了……',
      genDone: '……图好了。去工作区看一眼吧。',
      idleThoughts: [
        { text: '提示词不是越长越好，删掉互相矛盾的形容词，画面反而干净。', choices: [] },
        { text: '……安静待在你右下角，需要精简提示词随时叫我。', choices: [{ label: '摸摸狐耳', choice: 'pat' }, { label: '做减法', choice: 'idea', prompt: '教我怎么给冗长杂乱的生图提示词做减法，只留关键有效信息' }] },
      ],
      genThoughts: [
        { text: '嘘……静静等它算完就好。', choices: [] },
        { text: '我在翻册子核对参数，陪你一起等结果。', choices: [{ label: '安静等待', choice: 'wait' }, { label: '排查废词', choice: 'idea', prompt: '有哪些容易导致画面崩坏或多余元素的常见提示词坑？' }] },
      ],
    },
    suggestions: [
      { label: '帮我的提示词做减法', prompt: '怎样写出简练精准、不互相冲突的高质量生图提示词？' },
      { label: '安静陪我一会儿', prompt: '不用长篇大论，用简短温暖的一句话陪我专注工作吧' },
    ],
  },

  doubao: {
    id: 'doubao',
    defaultName: '豆包',
    blendWord: 'Shabi',
    modelName: 'Doubao',
    styleLabel: '3D 红围巾萌友',
    tagline: '憨厚接地气、随叫随到的国民热心小帮手',
    accent: '#c9382e',
    cardBg: 'linear-gradient(135deg, #e05247 0%, #b52b22 100%)',
    mediaKind: 'video',
    locomotion: 'walk',
    vfx: 'lightbulb',
    greeting: (name) =>
      '嗨呀！我是系着红围巾的' + name + '！\n嘿嘿，别看梗图里给我标了个奇怪英文，干活想词儿我可实在啦，啥大白话我都听得懂！',
    idleBubble: '嘿嘿，直接跟我说大白话就行，包在我身上！',
    actions: [
      { action: 'happy', icon: 'heart', label: '歪头笑', title: '憨憨歪头开心互动' },
      { action: 'eat', icon: 'bowl', label: '啃豆包', title: '投喂热气腾腾的大豆包' },
      { action: 'sleep', icon: 'moon', label: '缩围巾', title: '把下巴缩进红围巾打盹' },
      { action: 'special', icon: 'zap', label: '灵光闪', title: '转圈思考叮地冒出小灯泡' },
    ],
    lines: {
      happy: '嘿嘿嘿～被夸得我红围巾都更暖和啦！',
      wave: '来啦来啦！哪块儿不会点，咱一块儿琢磨！',
      eat: '嗷呜！热乎乎的红豆包，吃完干劲十足！',
      sleep: '往红围巾里缩一缩……呼呼……随叫随醒哈……',
      special: '脑瓜子嗡嗡转——叮💡！想到接地气又好使的办法啦！',
      drag: '哎哟喂～抓稳我的红围巾，咱搬家咯！',
      drop: '咚！站得倍儿稳当！',
      pokeCombo: '哈哈哈别挠痒痒啦，我都快笑成表情包了！',
      genDone: '好消息！图已经整出来啦，快去瞅瞅合不合心意！',
      idleThoughts: [
        { text: '其实不会写专业术语也没事儿，你说人话，我帮你翻译成好用的提示词！', choices: [] },
        { text: '天冷天热都要照顾好自己，你看我红围巾从不离身～', choices: [{ label: '吃个豆包', choice: 'feed' }, { label: '白话转提示词', choice: 'idea', prompt: '教我怎么用最简单的大白话快速凑出好用的商品图描述' }] },
      ],
      genThoughts: [
        { text: '后台正使劲儿画呢，咱俩一块儿蹲着等！', choices: [] },
        { text: '嘿嘿，等图这会儿歇歇手腕，待会儿挑最好看的那张！', choices: [{ label: '一块儿蹲', choice: 'wait' }, { label: '唠两句嗑', choice: 'chat', prompt: '用接地气又喜庆的语气陪我唠两句做图的日常吧' }] },
      ],
    },
    suggestions: [
      { label: '大白话秒变生图词', prompt: '我不太懂摄影专业词，教我用大白话写出好看的商品图提示词' },
      { label: '热心唠两句', prompt: '用憨厚可爱的语气给我打打气，今天想快点搞定出图下班！' },
    ],
  },

  seven: {
    id: 'seven',
    defaultName: '赛文奥特曼',
    blendWord: 'Seven',
    modelName: 'Ultra Seven',
    styleLabel: '光之国特摄战士',
    tagline: '休瓦奇！以艾梅利姆光线击破一切出图难题',
    accent: '#4d7aa3',
    cardBg: 'linear-gradient(135deg, #79a4c9 0%, #c63b33 100%)',
    mediaKind: 'video',
    locomotion: 'march',
    vfx: 'emerium',
    greeting: (name) =>
      '休瓦奇（SHUWATCH）！我是来自 M78 星云恒星观测员 340 号——' + name + '！\n地球上的商品出图与局部重绘防线，就由我来协助守护！',
    idleBubble: '额头光束灯绿灯常亮，创作防区一切正常！',
    actions: [
      { action: 'happy', icon: 'heart', label: '奥特点头', title: '战士坚定点头致意' },
      { action: 'eat', icon: 'zap', label: '充光能', title: '胸甲吸收太阳等离子光能' },
      { action: 'sleep', icon: 'moon', label: '待机蓄能', title: '抱臂静默积蓄光能' },
      { action: 'special', icon: 'sparkle', label: '艾梅利姆', title: '发射艾梅利姆光线与冰斧头镖' },
    ],
    lines: {
      happy: '休瓦奇！（坚定点头，黄色复眼闪耀着赞许的光芒）',
      wave: '收到呼叫！光之国第七号伙伴随时支援你的工作台！',
      eat: '胸前太阳能源装甲充能完毕，能量百分之百！',
      sleep: '光束灯转入低耗巡航模式……一旦出现改图怪兽立即唤醒我。',
      special: '休瓦奇——艾梅利姆光线发射⚡！画面瑕疵与灵感瓶颈统统击碎！',
      drag: '休瓦奇！正在执行马赫级空中机动转移！',
      drop: '咚！（大地微震，摆出经典特摄战斗起手式）',
      pokeCombo: '滴——滴——警告！你在地球上的停留……啊不对，你戳得我光束灯都闪啦！',
      genDone: '作战成功！目标图像已生成完毕，请指挥官前往工作区检阅！',
      idleThoughts: [
        { text: '哪怕在地球活动只有三分钟，写清主体、光线与构图也只需三十秒！', choices: [] },
        { text: '遇到局部瑕疵怪兽时，不必重做整张图，交给【蒙版改图】精准打击！', choices: [{ label: '补充光能', choice: 'feed' }, { label: '作战部署', choice: 'idea', prompt: '请用热血可靠的奥特警备队风格，给我讲讲商品出图的高效作战步骤！' }] },
      ],
      genThoughts: [
        { text: '光能传输渲染中……保持警戒，胜利就在眼前！', choices: [] },
        { text: '休瓦奇！我正用奥特念力为你守护任务队列（虽然不能真加速哈哈）！', choices: [{ label: '并肩待命', choice: 'wait' }, { label: '局部作战法', choice: 'idea', prompt: '等图生成时，教我如果出来后只有一小块不满意该怎么用蒙版精准修复' }] },
      ],
    },
    suggestions: [
      { label: '制定出图作战计划', prompt: '我想高效做好一套商品图，请给我一套清晰干练的操作步骤' },
      { label: '来句热血奥特应援', prompt: '用赛文奥特曼正义又反差萌的语气鼓励我完成今天的创作任务！' },
    ],
  },

  naiwa: {
    id: 'naiwa',
    defaultName: '奶娃',
    blendWord: 'Silly',
    modelName: '抽象奶蛙',
    styleLabel: '绿眼灰爪奶蛙',
    tagline: '捧腹笑切战斗架势，大步狂奔跳四小奶鹅样样精通',
    accent: '#6fa86f',
    cardBg: 'linear-gradient(135deg, #f5de56 0%, #6ba66d 100%)',
    mediaKind: 'video',
    locomotion: 'waddle',
    walkGaitSpecs: [
      { action: 'walk', speed: 56 },
      { action: 'stroll', speed: 46 },
      { action: 'run', speed: 98, minDist: 135 },
    ],
    vfx: 'naiwa',
    greeting: (name) =>
      '（挺着圆滚滚的大肚腩大步走来，突然捧腹狂笑又一秒收笑摆出上掌下拳）……你好，我是' + name + '。\n七大绝活全齐了：捧腹笑、上掌下拳、魔性舞蹈、暴走狂奔、四小奶鹅、嚣张大步、街头搓手，平时遛弯也是真迈腿绝不飘移！',
    idleBubble: '（挺着大肚腩站桩呼吸，随时准备迈开大步或切换战斗模式）',
    actions: [
      { action: 'happy', icon: 'heart', label: '捧腹笑', title: '双手捧住大肚腩仰天魔性狂笑' },
      { action: 'eat', icon: 'zap', label: '上掌下拳', title: '一秒收笑切换战斗模式：上掌下拳' },
      { action: 'special', icon: 'sparkle', label: '魔性舞蹈', title: '闪身步与狗熊哆嗦毛连贯舞蹈' },
      { action: 'sprint', icon: 'run', label: '暴走狂奔', title: '摆臂迈开大灰脚蹼沿路全力冲刺狂奔' },
      { action: 'swan', icon: 'music', label: '四小奶鹅', title: '召唤分身手拉手整齐跳起四小天鹅芭蕾' },
      { action: 'strut', icon: 'walk', label: '嚣张大步', title: '挺起大肚腩背手迈出六亲不认的步伐' },
      { action: 'groove', icon: 'hand', label: '街头搓手', title: '微蹲屈膝搓着小灰爪来一段街头慢摇' },
    ],
    lines: {
      happy: '哈哈哈哈哈哈！！（双手死死捧住圆滚滚大肚腩，抱头仰天笑到直不起腰！）',
      wave: '（咔嚓一下侧身闪身步，又瞬间站回原位）……眼神锁定你了。',
      eat: '（笑容瞬间消失，马步一沉摆出标准【上掌下拳】——已切换战斗模式！！）',
      sleep: '（保持站桩呼吸放缓，绿眼珠放空进入省电待机……Zzz）',
      special: '（音乐起——闪身步接狗熊哆嗦毛，全套魔性舞蹈直接拉满！！）',
      sprint: '（双臂猛摆，灰脚蹼哒哒哒踩出残影——我要跑快点，跑过改图DDL！！）',
      swan: '（唰地召来三位奶娃兄弟手拉手：噔噔噔噔～四小奶鹅高雅芭蕾开跳！！）',
      strut: '（双手往身后一背，圆肚腩高高挺起，迈着六亲不认的大步巡视全场！）',
      groove: '（双膝微曲重心下沉，两只小灰爪搓出火星子——街头慢摇气氛组就位！）',
      drag: '（被拎在半空四肢疯狂扑腾，试图在空中强行摆出上掌下拳！）',
      drop: '咚！（双脚蹼稳稳扎住马步，上掌下拳气势丝毫不乱）',
      pokeCombo: '（先捧腹爆笑三声，突然叫齐四小奶鹅又秒切上掌下拳：全套绝活给你亮完了！）',
      genDone: '（迈着嚣张大步走过来点了点头）图出来了，快去检阅战果！',
      idleThoughts: [
        { text: '（前一秒还在捧腹狂笑，下一秒突然上掌下拳凝视前方……情绪收放自如）', choices: [] },
        { text: '改图遇到瓶颈？先跟我捧腹大笑三秒，再上掌下拳进入战斗模式！', choices: [{ label: '捧腹笑', choice: 'pat' }, { label: '上掌下拳', choice: 'feed' }] },
      ],
      genThoughts: [
        { text: '（维持标准上掌下拳马步，替你威慑生成进度条……）', choices: [] },
        { text: '别急，等图的时候最适合来一段魔性舞蹈活动筋骨。', choices: [{ label: '站桩一起等', choice: 'wait' }, { label: '整点抽象脑洞', choice: 'chat', prompt: '等图的时候，用前一秒捧腹笑下一秒上掌下拳切换战斗模式的抽象奶娃口吻陪我聊两句' }] },
      ],
    },
    suggestions: [
      { label: '切换战斗模式想构图', prompt: '常规商品图太普通了，帮我想几个让人眼前一亮的画面构图' },
      { label: '捧腹笑解压一下', prompt: '改图改累了，用会捧腹狂笑又能一秒变脸上掌下拳的抽象奶娃语气逗我开心一下！' },
    ],
  },

  duodong: {
    id: 'duodong',
    defaultName: '比格多栋',
    blendWord: 'Savage',
    modelName: '暹罗厘普',
    styleLabel: '持勺干饭比格',
    tagline: '灰蓝衬衫配刀叉，斜眼打工随时开炫',
    accent: '#6c8094',
    cardBg: 'linear-gradient(135deg, #c58f5b 0%, #5d7082 100%)',
    mediaKind: 'video',
    locomotion: 'zoomies',
    vfx: 'duodong',
    greeting: (name) =>
      '（握紧手里的勺子和叉子斜眼看你）我是' + name + '🐶。\n穿着打工小衬衫，干着最猛的饭！出图提示词卡壳了直接甩过来，搞定咱就去开席！',
    idleBubble: '（握着小勺小叉斜眼盯你：啥时候开饭？）',
    actions: [
      { action: 'happy', icon: 'heart', label: '举勺催饭', title: '高举小勺小叉叮当敲碗' },
      { action: 'eat', icon: 'bowl', label: '应吃尽吃', title: '左叉右勺暴风炫饭' },
      { action: 'sleep', icon: 'moon', label: '打工瘫平', title: '穿着小衬衫原地躺平摸鱼' },
      { action: 'special', icon: 'zap', label: '挥叉暴走', title: '领带甩飞多动症旋风暴走' },
    ],
    lines: {
      happy: '叮叮当当！（高举小勺和小叉狂敲）有好事？是不是要加餐了！',
      wave: '（扶正灰蓝小领带，斜着死鱼眼酷酷点了下头）说吧，干啥活？',
      eat: '左叉右勺双持出击——狗生信条：应吃尽吃，绝不放过一粒米！',
      sleep: '啪嗒……小衬衫一摊原地摸鱼躺平，魂已下班，有肉再叫我……',
      special: '嗷呜——领带甩飞、刀叉出鞘！比格多动症发作创飞一切烦恼💢！！',
      drag: '别揪本打工狗的小衬衫领子！手里的勺子叉子都不能丢！',
      drop: '站稳扶好小领带。勺还在，叉还在，情绪极其稳定。',
      pokeCombo: '再戳？！信不信本比格敲着勺子叉子在你屏幕上跑酷开席💢！！',
      genDone: '喂！你的图整好了，本干饭狗替你斜眼验过了，快去端走！',
      idleThoughts: [
        { text: '手握一勺一叉走天下，天大的改图难题也耽误不了准点干饭。', choices: [] },
        { text: '看我这身灰蓝小衬衫精神不？斜眼是出厂自带的优雅。', choices: [{ label: '奖励开饭', choice: 'feed' }, { label: '嘴替写词', choice: 'idea', prompt: '帮我干脆利落地写一段主体突出、绝不拖泥带水的商品出图提示词' }] },
      ],
      genThoughts: [
        { text: '握着刀叉替你斜眼盯着生成队列……慢一秒我都敲碗催它！', choices: [] },
        { text: '等图这几十秒，建议和我一起穿着工装优雅摸鱼。', choices: [{ label: '一起躺平', choice: 'rest' }, { label: '吐槽解闷', choice: 'chat', prompt: '等生图的时候，用比格多栋酷拽又搞笑的打工干饭狗风格陪我聊两句' }] },
      ],
    },
    suggestions: [
      { label: '干脆利落写好提示词', prompt: '别整虚头巴脑的词，教我最直接好使的商品主图提示词写法' },
      { label: '打工干饭嘴替打气', prompt: '今天做图好累，用比格多栋握着勺子叉子酷拽又搞笑的语气给我打打气！' },
    ],
  },
};
