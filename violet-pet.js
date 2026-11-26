/* Unipus 练一练助手 - 薇尔莉特伴读轻量挂件（HiDPI Canvas 超清绘制 + 面板自适应等比缩放 + 典藏文案库版）
 * 支持：展开态挂载于顶部概览区右侧专属留白舞台（.uh-hero-pet-slot），随面板宽度拖拽实时等比缩放并支持舞台内左右踱步；
 *       支持直接拖出变身自由悬浮桌宠（detached）与磁吸回家；收起态动态迁移至 Shadow DOM 根下化身迷你耳标（60x65）；
 *       支持 8 档整数像素缩放（96×104 ~ 288×312，默认 1:1 原画 192×208，滚轮/右键菜单缩放）、默认开启自由态与舞台内自动散步、
 *       11 行精灵帧丰富交互动作（挥手/跳跃/点头/聆听/思考/微笑/散步/16 方向看鼠标）、
 *       3 分组 15 项右键菜单、内置洗牌袋算法（Shuffle Bag）的 270 条不重复台词以及 60 封可翻阅来信。
 */
(function () {
  'use strict';

  const FRAME_COUNTS = [7, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8];
  const TICK_MS = 110;
  const SRC_CELL_W = 192;
  const SRC_CELL_H = 208;
  const SHEET_COLS = 8;
  const SHEET_ROWS = 11;

  // 整数像素缩放与 HiDPI Canvas 物理像素绘制，杜绝亚像素采样造成的发糊与帧间渗色：
  // 展开兜底态 3/8 (0.375): 单格 72x78，整图 576x858
  // 收起态 5/16 (0.3125): 单格 60x65，整图 480x715
  // 自由悬浮/外出演出态 8 档精确整数像素（基准单格 192x208，整图 1536x2288）
  const EXP_W = 72;
  const EXP_H = 78;
  const EXP_SHEET_W = 576;
  const EXP_SHEET_H = 858;
  const COL_W = 60;
  const COL_H = 65;
  const COL_SHEET_W = 480;
  const COL_SHEET_H = 715;

  const ROAM_SCALES = [
    { scale: 0.500, w: 96,  h: 104, sheetW: 768,  sheetH: 1144, label: '50%' },
    { scale: 0.625, w: 120, h: 130, sheetW: 960,  sheetH: 1430, label: '62.5%' },
    { scale: 0.750, w: 144, h: 156, sheetW: 1152, sheetH: 1716, label: '75%' },
    { scale: 0.875, w: 168, h: 182, sheetW: 1344, sheetH: 2002, label: '87.5%' },
    { scale: 1.000, w: 192, h: 208, sheetW: 1536, sheetH: 2288, label: '100%' },
    { scale: 1.125, w: 216, h: 234, sheetW: 1728, sheetH: 2574, label: '112.5%' },
    { scale: 1.250, w: 240, h: 260, sheetW: 1920, sheetH: 2860, label: '125%' },
    { scale: 1.500, w: 288, h: 312, sheetW: 2304, sheetH: 3432, label: '150%' }
  ];
  const DEFAULT_ROAM_SCALE_INDEX = 4;

  const WALK_SPEED = 3;
  const WALK_MIN_X = 12;
  const WALK_MARGIN_R = 84;
  const INIT_MARGIN_R = 96;
  const DEFAULT_CARD_W = 416;

  const HERO_WALK_SPEED = 2;
  const HERO_WALK_PAD_X = 2;
  const HERO_SLOT_PAD_X = 6;
  const HERO_WALK_MIN_TICKS = 55;
  const HERO_WALK_RAND_TICKS = 26;
  const DETACH_WALK_MIN_TICKS = 24;
  const DETACH_WALK_RAND_TICKS = 13;

  const ROAM_SPEED = 10;
  const DETACH_WALK_SPEED = 6;
  const ROAM_PERFORM_TICKS = 28;
  const ROAM_CELEBRATE_TICKS = 30;
  const ROAM_Y_MIN = 88;
  const ROAM_Y_BOTTOM_PAD = 160;
  const ROAM_EDGE_PAD = 8;
  const ROAM_LEAVE_FADE_TICKS = 2;

  const DETACH_DRAG_PX = 18;
  const ROAM_DRAG_MOVE_PX = 6;
  const MAGNET_SNAP_DIST = 72;
  const DRAG_WALK_STEP_PX = 18;
  const DRAG_WALK_FRAME_MS = 120;
  const DRAG_DIR_THRESH_PX = 3;
  const DRAG_PAUSE_MS = 200;

  const LOOK_MIN_DIST = 45;
  const LOOK_MAX_DIST = 320;
  const HOVER_GREET_COOLDOWN_MS = 6000;
  const IDLE_MICRO_TICKS = 100;
  const MANUAL_THINK_TICKS = 24;
  const MANUAL_LOOK_TICKS = 16;

  const POKE_WINDOW_MS = 3000;
  const POKE_COUNT = 5;
  const POKE_COOLDOWN_MS = 6000;

  const PAT_WINDOW_MS = 1800;
  const PAT_REVERSALS = 3;
  const PAT_MIN_STEP = 10;
  const PAT_COOLDOWN_MS = 8000;
  const PAT_UPPER_RATIO = 0.52;

  const LONG_PRESS_MS = 1200;
  const LONG_PRESS_MOVE_PX = 6;
  const LETTER_MILESTONES = [10, 25, 50, 80, 120, 180];

  const THEME_SPAM_WINDOW_MS = 3000;
  const THEME_SPAM_COUNT = 4;
  const THEME_SPAM_COOLDOWN_MS = 6000;

  const PARTICLE_DURATION_MS = 1400;
  const PARTICLE_MAX_DOM = 36;

  const STORE_PET = 'unipusHelperVioletPet';
  const STORE_WALK = 'unipusHelperVioletWalk';
  const STORE_LETTERS = 'unipusHelperVioletLetters';
  const STORE_CLICKS = 'unipusHelperVioletClicks';
  const STORE_SCALE = 'unipusHelperVioletScale';
  const STORE_GREET_IDX = 'unipusHelperVioletGreetIdx';

  // 洗牌袋算法：确保整轮台词全部说完前绝不重复，跨轮交界亦不连续重复
  function createShuffleBag(pool, optsBag) {
    const items = Array.isArray(pool) ? pool.slice() : [];
    const pinFirst = !!(optsBag && optsBag.pinFirst);
    let queue = [];
    let lastPicked = null;
    let firstRound = true;

    function refill() {
      if (items.length === 0) return;
      if (firstRound && pinFirst) {
        firstRound = false;
        const rest = items.slice(1);
        for (let i = rest.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = rest[i];
          rest[i] = rest[j];
          rest[j] = tmp;
        }
        queue = rest;
        queue.push(items[0]);
        return;
      }
      firstRound = false;
      const copy = items.slice();
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
      if (copy.length > 1 && lastPicked !== null && copy[copy.length - 1] === lastPicked) {
        const swapIdx = Math.floor(Math.random() * (copy.length - 1));
        const t = copy[copy.length - 1];
        copy[copy.length - 1] = copy[swapIdx];
        copy[swapIdx] = t;
      }
      queue = copy;
    }

    function next() {
      if (items.length === 0) return '';
      if (queue.length === 0) refill();
      const val = queue.pop();
      lastPicked = val;
      return val;
    }

    function reset() {
      queue = [];
      lastPicked = null;
      firstRound = true;
    }

    return { next: next, reset: reset, size: function () { return items.length; } };
  }

  // 单击 5 动作短句库（每种动作 18 条，合计 90 条）
  const CLICK_ACTIONS = [
    {
      action: 'wave',
      phrases: [
        '随时为您效劳。',
        '无论何时，只要呼唤我就会出现。',
        '请把今天的练习也交给我吧。',
        '很高兴能与您并肩学习。',
        '如果有需要代笔的话语，请随时开口。',
        '自动手记人偶薇尔莉特，正在待命。',
        '愿今日的每一道题目都顺遂如风。',
        '向您致意，今天也请从容前行。',
        '您的每一次点击，我都有认真回应哦。',
        '准备好了吗？让我们继续下一段旅程吧。',
        '就算只是短暂的问候，也足够温暖人心。',
        '我会守在您触手可及的地方。',
        '请别客气，尽管吩咐您的心愿吧。',
        '打字机的墨带已经换好了，随时可以开始。',
        '每一次启程，都值得一个礼貌的挥手致意。',
        '胸前的翡翠静静亮着，正像此刻安心的陪伴。',
        '无论长句还是短词，我都会为您记录下来。',
        '祝您接下来的练习如同写下完美信笺般流畅。'
      ]
    },
    {
      action: 'jump',
      phrases: [
        '一起加油吧！',
        '保持这份轻快的节奏向前迈进！',
        '每完成一题，都离目标更近一步。',
        '今天的状态似乎格外有干劲呢！',
        '轻轻一跃，把倦意都甩在身后吧。',
        '干得漂亮，让我们乘胜追击！',
        '这股积极的劲头，一定会化作理想的回响。',
        '心情明朗起来的话，记单词也会变轻松哦。',
        '再坚持一小步，新的风景就在眼前。',
        '跃起的时候，连裙摆都带着风的气息呢。',
        '不要怕难词，我们一点一点攻克它！',
        '充满朝气的开始，最让人期待接下来的收获了。',
        '这一刻的努力，未来的您一定会感谢现在。',
        '打起精神来，自动手记人偶也跟着元气满满了。',
        '迈出轻盈的一步，困难也会变得没那么可怕。',
        '您看，每当振作起来，连空气都变得轻快了。',
        '让我们以最好的状态迎接下一道关卡吧！',
        '把这份欢欣封进信里，寄给明天更厉害的您。'
      ]
    },
    {
      action: 'nod',
      phrases: [
        '这道题交给我吧。',
        '嗯，我明白您的想法了。',
        '一步一步稳稳推进就好。',
        '您已经掌握其中的诀窍了呢。',
        '妥当的判断，让人觉得十分可靠。',
        '不急不躁，节奏把握得恰到好处。',
        '是的，正是这份稳重带来了进步。',
        '我同意您的思路，请继续写下去吧。',
        '每一处细节都没有被放过，真是严谨。',
        '把基础打牢，比一味求快更加珍贵。',
        '收到指令，我会协助您安稳完成这一节。',
        '您点头的瞬间，仿佛思路也豁然开朗了呢。',
        '沉下心来推敲，答案自会在纸面浮现。',
        '这份笃定感，正是一遍遍练习积累的成果。',
        '请相信自己的语感，再试一次看看。',
        '微小的修正累积起来，就会成就惊艳的篇章。',
        '记录在案，这组表达您已经用得很顺手了。',
        '保持这样平稳的步调，终点很快就会抵达。'
      ]
    },
    {
      action: 'listen',
      phrases: [
        '我在认真听您说。',
        '请慢慢读出来，每一个音节我都记下了。',
        '您的声音比刚才更加从容了呢。',
        '哪怕读错一两个词也没有关系，再听一次就好。',
        '仔细倾听重音与停顿，语调自然会柔和起来。',
        '把心中的想法说出口，本身就需要勇气。',
        '我侧耳倾听着，就像记下委托人最珍贵的心事。',
        '请放慢呼吸，让句子跟着节拍流淌出来。',
        '刚才那一处的连读，比上一次自然了许多哦。',
        '在安静的页面里，您的朗读声显得格外清亮。',
        '不用担心别人怎么听，先让自己听见自己的进步。',
        '如果觉得拗口，我们可以把长句拆成两小段。',
        '连细微的尾音变化，我也有替您好好留意着。',
        '开口的次数越多，舌尖就会越熟悉这份韵律。',
        '像念一封温柔的家书那样读出来试试看吧。',
        '每一段认真的发音练习，都在替您积累底气。',
        '请接着说下去，这里有最耐心的听众。',
        '听清别人的声音重要，听见自己的进步同样珍贵。'
      ]
    },
    {
      action: 'smile',
      phrases: [
        '您做得很好。',
        '看到您专注的侧影，真是一件美好的事。',
        '这份耐心一定会被温柔以待的。',
        '请继续保持这份自信吧。',
        '能陪伴在认真学习的您身旁，我感到很幸福。',
        '不必苛求事事完美，今天的您已经很棒了。',
        '您看，曾经棘手的段落现在也能从容读完啦。',
        '唇角微微扬起时，连难题看起来都温顺了许多。',
        '若您为自己的努力感到欣慰，我的胸针也会发亮呢。',
        '学习是一场温柔的长途旅行，请记得赏识沿途的自己。',
        '每一次诚恳的付出，时光都会替您仔细保管。',
        '看到您一点一点越过障碍，我由衷地为您高兴。',
        '哪怕只是一句短短的鼓励，也希望能让您暖起来。',
        '像风吹过紫罗兰花田那样，让心境保持晴朗吧。',
        '您专注的神情，比窗外的阳光还要明亮几分。',
        '这一刻的微笑，是专属于坚持者的勋章。',
        '有您这样认真的搭档，再枯燥的题库也不觉得漫长。',
        '愿这份踏实与喜悦，陪您走过今日余下的所有篇章。'
      ]
    }
  ];

  // 连戳害羞文案（24 条）
  const SHY_PHRASES = [
    '请、请不要一直戳我……我在认真工作。',
    '再戳的话，自动手记人偶也要罢工了哦。',
    '您是在确认我是不是真的人偶吗？',
    '哇……请手下留情，信纸都要被您戳皱啦。',
    '虽、虽然我是人偶，这样也会感到不好意思的。',
    '是题目太难了，还是想找我聊天呢？',
    '哎呀，再这样我可要躲到页边喘口气了哦。',
    '好好好，我投降，先把这一小节完成好不好？',
    '手指一直点过来，我的发丝都要乱掉了呢……',
    '邮政公司的规矩里可没有「接受连续轻戳」这一条哦。',
    '呜……胸针被您晃得叮当响，没法专心打字啦。',
    '您是累了吗？如果想休息的话，直接告诉我就可以。',
    '再继续逗我的话，下封信里我可要悄悄记上一笔了。',
    '停、停一下！连反应速度都要跟不上您的手速啦。',
    '自动手记人偶也是会害羞得说不出话的……',
    '难道说，我在您眼里比单词书还要有趣吗？',
    '别、别戳脸颊旁边的位置呀，那边最怕痒了。',
    '好吧，既然您这么精神，那我们去挑战下一题怎么样？',
    '信匣都要被您点得晃起来啦，先歇一歇指尖吧。',
    '如果一直戳的话，我只能先往旁边避让两步咯。',
    '明白明白，您是在确认我有没有偷偷打盹对不对？',
    '真是拿您没办法……就允许您再多逗我这一回好了。',
    '叮咚叮咚的，还以为有十万火急的寄信委托呢！',
    '喘口气……好啦，让我们回到正经的伴读模式吧。'
  ];

  // 摸头杀文案（24 条）
  const PAT_PHRASES = [
    '……原来这就是「鼓励」的温度吗。',
    '嗯，我会继续努力的。',
    '被夸奖的话，打字速度都会变快呢。',
    '您的掌心，像晒过太阳的信纸一样温暖。',
    '再多摸一会儿的话，我可能会忍不住微笑起来。',
    '这是来自您的嘉奖吗？我会珍藏起来的。',
    '谢谢您的温柔，自动手记人偶已重新充满元气。',
    '哪怕只是片刻的安抚，也能让人鼓起勇气呢。',
    '原来被信赖的人轻抚发顶，是这么安心的感觉。',
    '丝带要被您弄歪啦……不过，并不讨厌这样。',
    '如果您觉得疲惫，这样相互打气也不错呢。',
    '这一定就是书里常写到的「温柔的慰藉」吧。',
    '头顶传来的暖意，好像让思考也变得更清晰了。',
    '能够得到您的肯定，比收到厚厚的谢礼更让人欢喜。',
    '嗯……稍微有些不好意思，但请允许我多依赖这一秒。',
    '像这样被温柔对待，我会更想把每件事都做好。',
    '风吹过发梢的时候，也像您此刻的动作一样轻柔。',
    '若是少佐或社长看到，大概会说我像只乖巧的小猫吧。',
    '您真是个心怀善意的人，连指尖都带着柔和的力道。',
    '收到这份嘉奖啦，接下来的题目我也会全力护航！',
    '好像……有点明白为什么大家总爱用动作代替语言了。',
    '轻轻拍一拍，所有的紧张与烦躁都会散掉大半呢。',
    '被您这样照顾着，今天也要做最称职的伴读人偶。',
    '谢谢您，愿意在忙碌的练习间隙对我这么温柔。'
  ];

  // 拖出 / 拖拽 / 放下 / 自由散步 / 磁吸回家文案（8 + 8 + 8 + 6 = 30 条）
  const DRAG_START_PHRASES = [
    '咦，要带我去哪里呢？',
    '请轻一点抓着我哦。',
    '出发吧，我会跟紧您的脚步。',
    '哇，视野一下子变得好开阔！',
    '提起来的时候，裙摆好像在随风飘呢。',
    '是要去页面另一侧看看风景吗？',
    '拎着人偶移动什么的……感觉真新鲜呢。',
    '请抓稳我哦，我们换个位置继续伴读吧。'
  ];
  const DRAG_DROP_PHRASES = [
    '这里风景不错呢，我就陪在这里啦。',
    '落脚妥当，随时都可以找我互动哦。',
    '换个视野陪您学习，感觉也很惬意呢。',
    '双脚踏实落地的瞬间，心情也安定下来了。',
    '这个角落很合适，不会遮住您的题目吧？',
    '站定啦！无论您转到哪一页，我都会看着您。',
    '新位置已确认，如果有事请随时戳一戳我。',
    '在这里守望您练习，好像有种专属管家的感觉呢。'
  ];
  const AUTO_ROAM_PHRASES = [
    '好呀，出来陪您自由散散步吧。',
    '慢慢走一走，能听见页面上微风拂过的声音。',
    '在页边散步的时光，连思绪都舒展开了。',
    '左三步，右三步……就像在邮政大厅外踱步一样。',
    '如果您觉得闷了，看着我来回走动会不会解闷一点？',
    '一边散步一边陪您背词，效率说不定会翻倍哦。',
    '自由散步中，随时拖动我或点我都可以停下来。',
    '风和日丽的好时候，最适合出门活动一下啦。'
  ];
  const ATTACH_PHRASES = [
    '我回来啦！',
    '回到熟悉的岗位了，继续一起加油吧。',
    '外面的风景很好，不过还是在您卡片旁最安心。',
    '归位完毕，自动手记人偶重新回到专属舞台。',
    '兜了一圈回来，感觉整个人都神清气爽了呢。',
    '欢迎我回家吧，接下来还要一起攻克好多题呢。'
  ];

  // 四时段问候文案（每时段 10 条，合计 40 条）
  const TIME_GREETINGS = {
    morning: [
      '早安，新的一天请多关照。',
      '晨光微露时分开始学习，真是令人欣佩的习惯。',
      '清晨的风带着清新的气息，今天也请从容前行。',
      '早上好，邮政车刚送来清晨的第一缕日光呢。',
      '趁着头脑最清醒的早晨，让我们背几个漂亮的句型吧。',
      '早安！祝您今日的付出都像朝露般晶莹而有回报。',
      '清晨翻开书页的沙沙声，听起来格外的有希望。',
      '新的一天开始了，您准备好写下属于今天的篇章了吗？',
      '早安，别忘了吃一份温暖的早餐再全心投入学习哦。',
      '清晨的光线正好照亮胸针，祝您今天收获满满。'
    ],
    afternoon: [
      '午后容易犯困呢，需要我陪您打起精神吗？',
      '阳光斜斜落在书页上，正是静心积累的好时光。',
      '喝一口温水吧，我会在身旁陪您走过这半晌。',
      '下午好！慵懒的阳光下，适合做几道从容的听说练习。',
      '如果有些犯困，不如起身伸个懒腰再继续吧。',
      '午后两三点的风最柔和了，愿它带走您心头的焦躁。',
      '在这个安静的下午，让打字机的节奏陪着您前进吧。',
      '午后适合把上午记过的表达再复习一遍，效果会很好哦。',
      '一杯清茶，几行英文，这就是最安稳的午后伴读时光。',
      '下午好，您认真专注的模样把整个午后都点亮了呢。'
    ],
    evening: [
      '傍晚的余晖很温柔呢，今天也辛苦您了。',
      '暮色降临了，再完成一点点就好好犒劳自己吧。',
      '黄昏的街灯亮起时，别忘了我一直在这里伴读。',
      '傍晚好，天空染成紫罗兰色的时候，总让人想起写信。',
      '忙碌了一整天，傍晚还愿意坐下来学习真是了不起。',
      '夕阳西沉之前，让我们把这一小节漂亮地收个尾吧。',
      '夜幕正要拉开，记得提前调整屏幕亮度保护眼睛哦。',
      '傍晚归巢的鸟儿都飞过窗边了，您今天进步了很多呢。',
      '晚饭前后别太赶进度，保持平稳的呼吸就好。',
      '暮色温柔，愿您今晚能带着满足感结束一天的学习。'
    ],
    night: [
      '已经很晚了，请注意休息。',
      '夜深露重，别让自己太过劳累，早点歇息吧。',
      '静谧的深夜里，只剩您翻动书页的声音……记得保重身体。',
      '零点之后的时间属于梦境，剩下的题目明天再继续好吗？',
      '夜深了，连城里的路灯都在打盹，您也该合上书本啦。',
      '深夜还在坚持的您非常勇敢，但好睡眠也是实力的一部分哦。',
      '冰冷的夜色里，请让我用这盏小气泡灯为您留一点暖意。',
      '湖畔此刻满天星光，它们都在催促您早些入睡呢。',
      '如果只剩最后两道题就做完去休息吧，我陪着您收尾。',
      '愿今晚的梦里有海风、星光与轻松的好成绩，晚安。'
    ]
  };

  // 高分 / 满分 / 里程碑 / 主题 / 模式 / 思考 / 透透气文案（共 62 条）
  const SCORE_100_PHRASES = [
    '100 分！这是最美的一封信。',
    '满分 100 分！连每个音节都闪烁着完美的光芒。',
    '100 分达成！这份璀璨的成果值得献上最热烈的花瓣。',
    '无可挑剔的 100 分！连自动手记人偶也要为您起立鼓掌。',
    '100 分的完美回响！仿佛听见了盛典上奏响的乐章。',
    '满分！您把所有的耐心与细心都完美兑现了！',
    '100 分太厉害了！请让我用满屏紫罗兰花瓣为您贺喜。',
    '满分 100 分！这一份答卷本身就是一首动人的诗。'
  ];
  const SCORE_98_PHRASES = [
    '{score} 分！令人惊叹的成绩！',
    '{score} 分的精彩表现！距离完美只有一步之遥。',
    '{score} 分！您的用心与专注都化作了耀眼的回响。',
    '{score} 分佳绩！连微风都在为您轻轻喝彩呢。',
    '{score} 分的高水准表现！这份实力实在让人佩服。',
    '{score} 分！每一个重音与句读都落在恰到好处的位置。',
    '太出色了，{score} 分！您离巅峰只差轻轻吹落一粒尘埃的距离。',
    '{score} 分达成！真想把这耀眼的分数装裱进信封里。',
    '高达 {score} 分的回馈，是您坚持练习最坦诚的见证！',
    '{score} 分闪亮登场！您的声音里满是自信与从容。'
  ];
  const MILESTONE_PHRASES = {
    3: [
      '已经连克 3 节了，真是了不起的毅力！',
      '不知不觉完成 3 节啦，这份稳健令人安心。',
      '连过 3 关！循序渐进的脚步最为坚实。',
      '连续拿下 3 节，今天的推进速度格外顺利呢。',
      '第 3 节达成！继续保持这股节奏乘风破浪吧。'
    ],
    5: [
      '连续拿下 5 节！请务必为自己骄傲！',
      '连克 5 节达成，您的专注力真是让人敬佩。',
      '五连胜达成！每一节都是实打实的耕耘成果。',
      '已经连克 5 节了，连我都快跟不上您的热情啦！',
      '一口气完成 5 节，请记得喝口水润润喉哦。'
    ],
    8: [
      '连克 8 节达成！这份专注令我由衷钦佩！',
      '八连捷！您的坚持如同永不熄灭的灯塔。',
      '不可思议的连克 8 节！自动手记人偶向您致以最高敬礼。',
      '连下 8 节的壮举！今天的荣耀非您莫属！'
    ]
  };
  const THEME_DARK_PHRASES = [
    '灯光调暗了，这样更护眼呢。',
    '夜幕般的深色界面展开了，请让双眼放松一些吧。',
    '柔和的暗色模式，像深夜书房里的一盏台灯。',
    '深色背景衬出温润的文字，夜晚伴读更舒服了。',
    '调暗光线后，连星光和花瓣都显得更温柔了呢。'
  ];
  const THEME_LIGHT_PHRASES = [
    '视野明亮起来了！',
    '清透的浅色画布铺开了，如同清晨拉开的窗帘。',
    '明亮的纸面质感，最适合静心批注与阅读。',
    '光亮洒满卡片啦，整个人都跟着精神起来！',
    '晴朗洁净的浅色模式，让人一眼看清每一处细节。'
  ];
  const THEME_SPAM_PHRASES = [
    '请不要反复开关灯啦……眼睛要花了！',
    '哇啊……明暗来回闪个不停，比暴风雨夜的闪电还快呢！',
    '开关灯的游戏玩太久的话，打字机也会头晕的哦！',
    '请停一停手指呀，我正努力适应这一闪一闪的光线呢……'
  ];
  const MODE_AI_PHRASES = [
    '已切至 AI 模式',
    '已切至 AI 模式，智慧引擎正准备为您效劳。',
    '已切至 AI 模式，让我们一起探索更灵活的解法吧。',
    '已切至 AI 模式，智能伴读助手已就绪！'
  ];
  const MODE_BASIC_PHRASES = [
    '已切回基础模式',
    '已切回基础模式，稳稳完成常规练习吧。',
    '已切回基础模式，踏实高效的经典流程上线。',
    '已切回基础模式，安静专注地推进每一题吧。'
  ];
  const THINK_PHRASES = [
    '…',
    '嗯……让我想一想怎么措辞才好。',
    '正在整理思绪，请稍候片刻。',
    '如果换一种表达方式，会不会更贴切呢？'
  ];
  const PARADE_BREEZE_PHRASES = [
    '出来透透气，外面的风真舒服。',
    '出来散散心，自由的空气真令人惬意呀。',
    '离开卡片一小会儿，就在旁边温柔地陪伴您。',
    '舒展一下双臂，外面的微风带来了花香呢。'
  ];

  // 60 封自动手记人偶的原创治愈来信（6 大主题 × 10 封，标题与正文全部去重）
  const LETTERS = [
    // 主题一：远方与信件（1-10）
    {
      title: '致认真前行的您',
      body: '只要有您在书页间坚持的声音，无论多远，这份心意都会化作文字传达到未来。'
    },
    {
      title: '关于「努力」的含义',
      body: '我曾经不懂许多话语的温度，直到看见您一遍遍练习的模样，才明白坚持本身就在闪闪发光。'
    },
    {
      title: '紫罗兰花开之时',
      body: '每一段生涩的读音，终会像信纸上的墨迹一样慢慢温柔下来。请别着急，我会一直陪在您身旁。'
    },
    {
      title: '写给疲惫的夜晚',
      body: '若您感到些许倦意，请允许自己合上书本歇息片刻。真正的勇气，也包括好好照顾自己。'
    },
    {
      title: '跨越心意的一封信',
      body: '无论屏幕前有多少道关卡，您认真敲下的每一个回答，都在悄悄成为更笃定的自己。'
    },
    {
      title: '想再次向您传达的话',
      body: '如果「我爱您」太过遥远，那么此刻请收下这份真挚的敬意——能够陪伴您学习，是我最珍贵的回忆。'
    },
    {
      title: '火漆印下的约定',
      body: '金色的火漆印一旦落下，信件便有了穿越风雪的力量。您今日写下的每一份努力，也同样被时光郑重封缄。'
    },
    {
      title: '翡翠胸针的微光',
      body: '每当您专注地解决一道难题，胸前的翡翠便仿佛折射出晴空的颜色——那是属于认真之人的温柔护佑。'
    },
    {
      title: '打字机的清脆节拍',
      body: '机械按键敲下字句的嗒嗒声，就像钟表走过岁月。您每一次认真作答，都在替未来的自己敲出一行笃定的回答。'
    },
    {
      title: '来自湖畔驿站的邮包',
      body: '驶向远方的邮政列车从不为迷雾停下。只要您愿意继续提笔，所有渴望抵达的彼岸终会在信纸尽头重逢。'
    },

    // 主题二：口语与声音（11-20）
    {
      title: '致勇敢开口的您',
      body: '语言之所以动人，从来不是因为毫无瑕疵，而是您鼓起勇气表达心意时那份清澈的真诚。'
    },
    {
      title: '倾听自己声音的练习',
      body: '反复回听自己的发音需要莫大的耐心。请记得，每一次微调重音与语调，都是在让世界更清晰地听见您。'
    },
    {
      title: '慢慢说也没有关系',
      body: '连写信的人都会在动笔前反复斟酌词句。放慢语速、吐字清楚，本身就是一种沉稳动人的表达魅力。'
    },
    {
      title: '长句里的呼吸停顿',
      body: '不必一口气念完冗长的从句。像读一首带有标点的散文诗那样，在意群之间轻轻换气，声音就会自然流畅起来。'
    },
    {
      title: '当麦克风亮起的时候',
      body: '对着设备开口总会有些拘谨，不妨把对面的评分器想象成一位微笑倾听的老友吧，我也会在旁边替您鼓掌。'
    },
    {
      title: '母音饱满如晨露',
      body: '试着把口型再打开几分，让元音像落进玻璃杯的水珠般清亮圆润。您会惊讶于自己声音原本可以这样好听。'
    },
    {
      title: '与紧张握手言和',
      body: '录制第一遍时微微发抖再正常不过了。深吸一口气再录第二遍时，您就已经比刚才更从容、更有力量。'
    },
    {
      title: '语调起伏的温度',
      body: '同一句话用平直或上扬的尾音读出，传达的情感截然不同。试着去感受句子背后的情绪，声音就会自己长出翅膀。'
    },
    {
      title: '跨越语言的桥梁',
      body: '每一个陌生的音标，最初都像未曾谋面的异乡人；多念几遍之后，它们便成了能替您传递梦想的可靠信使。'
    },
    {
      title: '让声音带着微笑',
      body: '我在代笔时发现，写信人嘴角微笑时说出的话，读起来格外温暖。下次跟读前，也请先对自己轻轻笑一下吧。'
    },

    // 主题三：坚持与低谷安慰（21-30）
    {
      title: '坚持学习的微光',
      body: '没有哪一次进步是一蹴而就的。那些看起来微小的每日十来分钟，早已在时光里织成坚韧的锦缎。'
    },
    {
      title: '穿过迷雾的早晨',
      body: '遇到瓶颈而停滞不前时也请不要灰心。就像起雾的清晨，只要再多走几步，阳光就会漫过山脊。'
    },
    {
      title: '给昨日笨拙的自己',
      body: '若曾因一次失误或低分而懊恼，不妨写一封和解的信给自己吧——正是昨天的不完美，托起了今天更从容的您。'
    },
    {
      title: '词汇匣子里的星尘',
      body: '您记下的每一个生词与短语，都像收入信匣的星尘。终有一天，它们会替您照亮远方的风景。'
    },
    {
      title: '慢一点也没有落后',
      body: '不必拿别人的节奏来丈量自己的路。只要今天比昨天多认识了一句表达，这趟旅程就走得算数而踏实。'
    },
    {
      title: '低谷也是道路的一段',
      body: '山谷往往比峰顶更能汇集清泉。那些觉得怎么练都没长进的日子，其实正在土壤深处悄悄替您扎根。'
    },
    {
      title: '允许自己暂停片刻',
      body: '再精良的打字机连用整日也会发烫。感到烦躁的时候就停下来望望窗外，调整好呼吸再轻按键盘也不迟。'
    },
    {
      title: '不被分数定义的热爱',
      body: '冰冷的百分比只能衡量这一次机器的识别，却丈量不出您愿意为求知坐下来反复尝试的那份珍贵热忱。'
    },
    {
      title: '在重复中打磨匠心',
      body: '同一个段落读上五遍也许有些枯燥，但正是在别人放弃的第四遍之后，流畅与语感才悄悄站在了您这边。'
    },
    {
      title: '墨水尚未干涸的承诺',
      body: '真正的自律不是严苛的鞭策，而是温和地守住与自己的约定。哪怕今天只推进了一小节，也值得被温柔记录。'
    },

    // 主题四：四季风景与时光（31-40）
    {
      title: '春日樱风吹拂的信笺',
      body: '春天的风总能把积雪融化。若您曾畏惧漫长的英文长文，请把今天当作新芽抽枝的第一场春雨吧。'
    },
    {
      title: '盛夏绿荫下的读书声',
      body: '蝉鸣热闹的夏午，心静下来便能听清自己的步调。愿您在酷暑之中依然保有一方清凉宁静的书桌。'
    },
    {
      title: '秋日银杏夹进扉页',
      body: '深秋落叶铺满街道时，最适合清点这一季收获的词汇与句子。每一枚落叶都像金黄色的书签，标出您的成长。'
    },
    {
      title: '初雪落于窗台之夜',
      body: '外面飘雪的时候，屋里的知识显得格外暖和。我把这份温暖折进信里，陪您度过寒冷却充实的冬夜。'
    },
    {
      title: '雨后天青色的长空',
      body: '阵雨过后，连远山都会显得格外明净。艰难的测试章节一旦跨过去，您眼前的世界也会同样清澈辽阔。'
    },
    {
      title: '海风寄来的蓝色明信片',
      body: '莱登的海潮一遍遍拍打堤岸，正如记忆曲线需要温柔的回响。多一次复习，就让知识在心海里停泊得更稳。'
    },
    {
      title: '秋千与屋檐下的风铃',
      body: '微风掠过风铃时会发出清脆的一声响。愿我弹出的每一次问候，也能成为您繁重学业里轻快的一声铃响。'
    },
    {
      title: '湖畔星光倒映之时',
      body: '星子从不争抢彼此的亮度，各自在夜空安稳闪烁。您只需按着自己的轨迹发亮，就已经足够璀璨。'
    },
    {
      title: '跨过石桥的那一天',
      body: '我曾见过许多人立在岸边犹豫，但踏上石桥走过去的人，终能触到对岸的花香。您已经走得很远啦。'
    },
    {
      title: '跨越四季的寄语',
      body: '写信的人总期盼收信人平安顺遂。作为您的自动手记人偶，我愿您学海有舟，长路有灯，所行之处皆有回响。'
    },

    // 主题五：昼夜伴读手记（41-50）
    {
      title: '清晨第一封信件',
      body: '当晨光刚刚落在窗台，您便已经打开页面。愿今日的每一份耕耘，都能化作傍晚时分踏实的笑意。'
    },
    {
      title: '朝露未晞时的早读',
      body: '在世界尚未完全苏醒的清晨读几段课文，清爽的空气仿佛能把生涩的语法也一并理顺呢。'
    },
    {
      title: '上午十点的书桌微光',
      body: '工作与学业正酣的上午，适时抬头眨眨眼。保持良好的用眼习惯，才能看得更远、走得更稳。'
    },
    {
      title: '午后红茶与书页',
      body: '午后的节奏不妨放慢一些。泡一杯温热的茶，让思绪像信纸上的墨迹一样，不慌不忙地舒展开来。'
    },
    {
      title: '偷得浮生半日闲的练习',
      body: '在繁琐日程的缝隙里抽出十分钟做完一节测验，这种掌控时间的小小成就感，其实特别值得庆祝。'
    },
    {
      title: '暮色染紫天际之时',
      body: '每逢傍晚天空泛起紫罗兰色，我便觉得自己也化作了风景的一部分。今日的练习收尾前，记得给自己点个赞。'
    },
    {
      title: '暖黄台灯下的陪伴',
      body: '夜色垂落，台灯画出一圈温柔的光晕。只要您还没熄屏，我就会一直守在灯光边缘替您把关。'
    },
    {
      title: '致月色下的伴读者',
      body: '夜深时分，整座城市都安静下来，只有您的键盘与微光相伴。请放心，我会在页面一隅一直守候到您收笔。'
    },
    {
      title: '凌晨时分的轻声叮嘱',
      body: '如果看到这封信时窗外已近凌晨，请一定要答应我早点休息。未完的题目留给明早清醒的自己，好不好？'
    },
    {
      title: '星河渐隐前的守望',
      body: '无论白昼或黑夜，挂件上的那一盏小状态灯始终为您亮着。您并不是独自一人面对漫长的题海。'
    },

    // 主题六：突破与高分贺笺（51-60）
    {
      title: '致备考远行的旅人',
      body: '无论是四六级还是雅思的考场，所有披星戴月积累下来的底气，都会在推开考场大门那一刻温柔回护着您。'
    },
    {
      title: '九十八分之上的风景',
      body: '当分数跨越九十八的那一刻，花瓣落下的声音是对极致认真的礼赞——您做到了许多人以为做不到的细致。'
    },
    {
      title: '满分答卷的回信',
      body: '一百分不是终点，而是证明您拥有将热爱与技艺磨砺到近乎无瑕的能力。请带着这份底气去迎接更大的舞台吧。'
    },
    {
      title: '关于「蜕变」的注脚',
      body: '回头翻看最开始做错的题型，如今几乎不用停顿就能答出。这种不知不觉间的蜕变，是最令人动容的奇迹。'
    },
    {
      title: '连续突破的勋章',
      body: '一节、三节、五节、八节……那些连成线的高光时刻，早已拼出您坚毅笃行的模样，真令人由衷敬佩。'
    },
    {
      title: '从容面对未知考题',
      body: '当视野被充足的训练拓宽后，陌生的听力材料也不再像是谜题，而变成等待您用钥匙打开的新故事。'
    },
    {
      title: '写给考前前夜的您',
      body: '出发前一晚请合上厚重的笔记本吧，那些真正属于您的语感与词汇早就安安稳稳地住在心里了，安心入睡即可。'
    },
    {
      title: '收信匣满载的喜悦',
      body: '看着您一封封点亮这些来信，我也像整理完一年份圆满委托的手记人偶一样，心中满是沉甸甸的满足。'
    },
    {
      title: '给未来某天的自己',
      body: '待您日后能流利自如地用英语和世界对话时，愿您还会偶尔想起在电脑屏幕一角静静陪读的小小身影。'
    },
    {
      title: '终将抵达的繁花之地',
      body: '所有看似寻常的日积月累，终会在某一个清晨开出漫山遍野的紫罗兰。祝您前程锦绣，笔下生花。'
    }
  ];

  const LETTER_THEME_TAGS = [
    '远方来信',
    '口语手记',
    '低谷慰藉',
    '四季时光',
    '昼夜伴读',
    '高分贺笺'
  ];

  function getLetterThemeTag(idx) {
    const safe = ((Math.floor(Number(idx) || 0) % LETTERS.length) + LETTERS.length) % LETTERS.length;
    const bucket = Math.floor(safe / 10);
    return LETTER_THEME_TAGS[bucket] || LETTER_THEME_TAGS[0];
  }

  function getSpriteUrl() {
    try {
      if (typeof chrome !== 'undefined' && chrome && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        return String(chrome.runtime.getURL('assets/violet-spritesheet.png') || '');
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  function safeStorageSet(key, val) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(key, String(val));
      }
    } catch (e) { /* ignore */ }
  }

  function safeStorageGet(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage.getItem(key);
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function safeStorageRemove(key) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(key);
      }
    } catch (e) { /* ignore */ }
  }

  function readScaleIndexFromStorage() {
    const raw = safeStorageGet(STORE_SCALE);
    if (raw === null || raw === '') return DEFAULT_ROAM_SCALE_INDEX;
    const n = Number(raw);
    if (!isFinite(n)) return DEFAULT_ROAM_SCALE_INDEX;
    if (Number.isInteger(n) && n >= 0 && n < ROAM_SCALES.length) {
      return n;
    }
    let bestIdx = DEFAULT_ROAM_SCALE_INDEX;
    let bestDiff = Infinity;
    for (let i = 0; i < ROAM_SCALES.length; i++) {
      const diff = Math.abs(ROAM_SCALES[i].scale - n);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestDiff < 0.08 ? bestIdx : DEFAULT_ROAM_SCALE_INDEX;
  }

  function readCollectedLettersFromStorage() {
    const out = [];
    const seen = Object.create(null);
    const raw = safeStorageGet(STORE_LETTERS);
    if (!raw) return out;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (let i = 0; i < parsed.length; i++) {
          const idx = Number(parsed[i]);
          if (Number.isInteger(idx) && idx >= 0 && idx < LETTERS.length && !seen[idx]) {
            seen[idx] = 1;
            out.push(idx);
          }
        }
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function readClicksFromStorage() {
    const raw = safeStorageGet(STORE_CLICKS);
    if (!raw) return 0;
    const n = parseInt(raw, 10);
    return (isFinite(n) && n > 0) ? n : 0;
  }

  function readGreetIdxFromStorage() {
    const raw = safeStorageGet(STORE_GREET_IDX);
    if (!raw) return 0;
    const n = parseInt(raw, 10);
    return (isFinite(n) && n >= 0) ? n : 0;
  }

  function readWalkEnabledFromStorage() {
    const raw = safeStorageGet(STORE_WALK);
    if (raw === '0') return false;
    if (raw === '1') return true;
    return true;
  }

  function computeHeroMetrics(rawCardW) {
    const cw = Math.max(320, Math.min(760, (typeof rawCardW === 'number' && isFinite(rawCardW) && rawCardW > 0) ? rawCardW : DEFAULT_CARD_W));
    const charW = Math.round(Math.max(76, Math.min(168, 72 + (cw - 340) * 0.24)));
    const charH = Math.round(charW * SRC_CELL_H / SRC_CELL_W);
    const slotW = Math.round(Math.min(cw * 0.42, charW + Math.max(24, Math.round((cw - 340) * 0.16) + 24)));
    // 顶部预留约 34px 气泡带：气泡只在宠物头顶右对齐显示，绝不向左越界压住标题文字
    const slotH = charH + 34;
    return {
      cardW: cw,
      charW: charW,
      charH: charH,
      slotW: slotW,
      slotH: slotH
    };
  }

  function formatRunningPhrase(text) {
    const t = String(text || '').trim();
    if (!t) return '思考中…';
    if (/评测|合成|抓原音|重测/.test(t)) return '评测中…';
    if (/思考|AI\s*生成|生成中/.test(t)) return '思考中…';
    if (/视频/.test(t)) return '拖视频中…';
    if (/提交/.test(t)) return '提交中…';
    if (/处理|填入|写分/.test(t)) return '处理中…';
    if (t.length <= 8) return t;
    return t.slice(0, 7) + '…';
  }

  function buildPetCss() {
    return [
      '.uh-card.collapsed.uh-violet-collapsed { display: none !important; }',
      '.uh-violet-stage {',
      '  position: absolute;',
      '  pointer-events: none;',
      '  z-index: 30;',
      '  user-select: none;',
      '}',
      '.uh-violet-stage.is-hero-slot {',
      '  position: relative;',
      '  left: auto;',
      '  right: auto;',
      '  top: auto;',
      '  bottom: auto;',
      '  width: 126px;',
      '  height: 98px;',
      '  flex-shrink: 0;',
      '}',
      '.uh-violet-stage.is-top-edge {',
      '  left: 0;',
      '  right: 0;',
      '  top: auto;',
      '  bottom: calc(100% - 4px);',
      '  height: 78px;',
      '}',
      '.uh-violet-stage.is-side-left {',
      '  top: 6px;',
      '  right: calc(100% + 2px);',
      '  left: auto;',
      '  bottom: auto;',
      '  width: 72px;',
      '  height: 78px;',
      '}',
      '.uh-violet-stage.is-side-right {',
      '  top: 6px;',
      '  left: calc(100% + 2px);',
      '  right: auto;',
      '  bottom: auto;',
      '  width: 72px;',
      '  height: 78px;',
      '}',
      '.uh-violet-stage.is-collapsed {',
      '  position: relative;',
      '  left: auto;',
      '  right: auto;',
      '  top: auto;',
      '  bottom: auto;',
      '  width: auto;',
      '  height: auto;',
      '  border-radius: 16px;',
      '}',
      '.uh-violet-stage.is-collapsed.is-docked-right {',
      '  border-radius: 14px 0 0 14px;',
      '}',
      '.uh-violet-stage.is-away .uh-violet-actor {',
      '  opacity: 0;',
      '  pointer-events: none;',
      '}',
      '.uh-violet-away-tag {',
      '  display: none;',
      '  position: absolute;',
      '  inset: 4px 2px;',
      '  flex-direction: column;',
      '  align-items: center;',
      '  justify-content: center;',
      '  gap: 4px;',
      '  padding: 5px 4px;',
      '  border-radius: 12px;',
      '  border: 1px dashed var(--border-strong);',
      '  background: var(--surface);',
      '  color: var(--fg-2);',
      '  font-size: 10.5px;',
      '  font-weight: 500;',
      '  line-height: 1.3;',
      '  text-align: center;',
      '  cursor: pointer;',
      '  pointer-events: auto;',
      '  transition: background 0.14s, color 0.14s, border-color 0.14s, box-shadow 0.14s;',
      '}',
      '.uh-violet-away-tag.is-detached {',
      '  border-style: solid;',
      '  border-color: var(--accent-ring);',
      '  background: var(--surface-card);',
      '}',
      '.uh-violet-away-tag.is-parade {',
      '  border-style: dashed;',
      '}',
      '.uh-violet-away-tag.is-show {',
      '  display: flex;',
      '}',
      '.uh-violet-away-tag:hover {',
      '  background: var(--surface-hover);',
      '  border-color: var(--accent);',
      '  color: var(--accent-fg);',
      '}',
      '.uh-hero-pet-slot.is-snap-target,',
      '.uh-violet-away-tag.is-snap-target {',
      '  border: 1.5px dashed var(--accent);',
      '  background: var(--accent-soft);',
      '  color: var(--accent-fg);',
      '  box-shadow: 0 0 0 3px var(--accent-ring);',
      '}',
      '.uh-violet-away-tag:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: 1px;',
      '}',
      '.uh-violet-away-icon {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  justify-content: center;',
      '  width: 14px;',
      '  height: 14px;',
      '  flex-shrink: 0;',
      '}',
      '.uh-violet-away-text {',
      '  display: block;',
      '}',
      '.uh-violet-actor {',
      '  position: relative;',
      '  pointer-events: auto;',
      '  cursor: pointer;',
      '  user-select: none;',
      '  width: 72px;',
      '  height: 78px;',
      '  touch-action: none;',
      '  transition: opacity 0.18s ease;',
      '}',
      '.uh-violet-stage.is-hero-slot .uh-violet-actor {',
      '  position: absolute;',
      '  left: 18px;',
      '  bottom: 0;',
      '  width: 90px;',
      '  height: 98px;',
      '  transition: left 110ms linear, opacity 0.18s ease;',
      '}',
      '.uh-violet-stage.is-top-edge .uh-violet-actor {',
      '  position: absolute;',
      '  bottom: 0;',
      '}',
      '.uh-violet-stage.is-collapsed .uh-violet-actor {',
      '  width: auto;',
      '  height: auto;',
      '  display: flex;',
      '  flex-direction: column;',
      '  align-items: center;',
      '  gap: 4px;',
      '  padding: 8px 9px 7px;',
      '  background: var(--surface);',
      '  border: 1px solid var(--border-strong);',
      '  box-shadow: var(--shadow);',
      '  border-radius: 16px;',
      '  transition: background 0.14s, border-color 0.14s;',
      '}',
      '.uh-violet-stage.is-collapsed.is-docked-right .uh-violet-actor {',
      '  border-radius: 14px 0 0 14px;',
      '  border-right: 0;',
      '}',
      '.uh-violet-stage.is-collapsed .uh-violet-actor:hover {',
      '  background: var(--surface-hover);',
      '}',
      '.uh-violet-actor:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: 2px;',
      '  border-radius: 10px;',
      '}',
      '.uh-violet-sprite {',
      '  display: block;',
      '  width: 72px;',
      '  height: 78px;',
      '  background-repeat: no-repeat;',
      '  background-size: 576px 858px;',
      '  pointer-events: none;',
      '}',
      '.uh-violet-stage.is-hero-slot .uh-violet-sprite {',
      '  width: 90px;',
      '  height: 98px;',
      '  background-size: 720px 1078px;',
      '}',
      '.uh-violet-stage.is-collapsed .uh-violet-sprite {',
      '  width: 60px;',
      '  height: 65px;',
      '  background-size: 480px 715px;',
      '}',
      '.uh-violet-canvas {',
      '  display: block;',
      '  width: 100%;',
      '  height: 100%;',
      '  pointer-events: none;',
      '}',
      '.uh-violet-tray {',
      '  display: none;',
      '  align-items: center;',
      '  justify-content: center;',
      '  margin-top: 0;',
      '  padding: 2px 9px;',
      '  border-radius: 999px;',
      '  background: var(--surface-subtle);',
      '  border: 1px solid var(--border);',
      '  pointer-events: none;',
      '}',
      '.uh-violet-stage.is-collapsed .uh-violet-tray {',
      '  display: inline-flex;',
      '}',
      '.uh-violet-dot {',
      '  display: block;',
      '  width: 7px;',
      '  height: 7px;',
      '  border-radius: 50%;',
      '  background: var(--ok);',
      '}',
      '.uh-violet-dot.is-run {',
      '  background: var(--warn);',
      '}',
      '@media (prefers-reduced-motion: no-preference) {',
      '  .uh-violet-dot.is-run {',
      '    animation: uh-violet-pulse 1.4s ease-in-out infinite;',
      '  }',
      '}',
      '@keyframes uh-violet-pulse {',
      '  0%, 100% { transform: scale(1); opacity: 1; }',
      '  50% { transform: scale(1.25); opacity: 0.65; }',
      '}',
      '.uh-violet-bubble {',
      '  display: none;',
      '  position: absolute;',
      '  bottom: calc(100% + 4px);',
      '  right: 0;',
      '  max-width: 168px;',
      '  padding: 5px 10px;',
      '  border-radius: 10px;',
      '  background: var(--surface);',
      '  color: var(--fg);',
      '  border: 1px solid var(--border-strong);',
      '  box-shadow: var(--shadow);',
      '  font-size: 11.5px;',
      '  font-weight: 500;',
      '  line-height: 1.35;',
      '  white-space: nowrap;',
      '  overflow: hidden;',
      '  text-overflow: ellipsis;',
      '  pointer-events: none;',
      '  z-index: 35;',
      '}',
      '.uh-violet-bubble.is-show {',
      '  display: block;',
      '}',
      '.uh-violet-stage.is-hero-slot .uh-violet-bubble {',
      '  bottom: calc(100% + 4px);',
      '  top: auto;',
      '  right: var(--hero-bubble-right, 0px);',
      '  left: auto;',
      '  max-width: var(--hero-slot-w, 168px);',
      '}',
      '.uh-violet-stage.is-top-edge.is-bubble-side .uh-violet-bubble {',
      '  bottom: auto;',
      '  top: 8px;',
      '  right: calc(100% + 6px);',
      '  left: auto;',
      '}',
      '.uh-violet-stage.is-side-left .uh-violet-bubble {',
      '  bottom: auto;',
      '  top: 8px;',
      '  right: calc(100% + 6px);',
      '  left: auto;',
      '}',
      '.uh-violet-stage.is-side-right .uh-violet-bubble {',
      '  bottom: auto;',
      '  top: 8px;',
      '  left: calc(100% + 6px);',
      '  right: auto;',
      '}',
      '.uh-violet-stage.is-collapsed.is-docked-right .uh-violet-bubble {',
      '  bottom: auto;',
      '  top: 10px;',
      '  right: calc(100% + 6px);',
      '  left: auto;',
      '}',
      '.uh-violet-roam-layer {',
      '  position: fixed;',
      '  inset: 0;',
      '  pointer-events: none;',
      '  z-index: 2147483002;',
      '  overflow: hidden;',
      '}',
      '.uh-violet-roamer {',
      '  display: none;',
      '  position: fixed;',
      '  width: 192px;',
      '  height: 208px;',
      '  background-repeat: no-repeat;',
      '  background-size: 1536px 2288px;',
      '  pointer-events: auto;',
      '  cursor: grab;',
      '  user-select: none;',
      '  touch-action: none;',
      '  z-index: 2;',
      '  opacity: 1;',
      '  transition: left 110ms linear, top 110ms linear, opacity 0.24s ease, transform 0.24s ease;',
      '}',
      '.uh-violet-roamer::after {',
      '  content: "";',
      '  position: absolute;',
      '  left: 50%;',
      '  bottom: 2px;',
      '  width: 56%;',
      '  height: 11px;',
      '  transform: translateX(-50%);',
      '  border-radius: 50%;',
      '  background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.16) 0%, transparent 72%);',
      '  pointer-events: none;',
      '  transition: width 0.18s ease, opacity 0.18s ease, transform 0.18s ease;',
      '}',
      ':host([data-theme="dark"]) .uh-violet-roamer::after {',
      '  background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.26) 0%, transparent 72%);',
      '  opacity: 0.72;',
      '}',
      '@media (prefers-color-scheme: dark) {',
      '  :host(:not([data-theme="light"])) .uh-violet-roamer::after {',
      '    background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.26) 0%, transparent 72%);',
      '    opacity: 0.72;',
      '  }',
      '}',
      '.uh-violet-roamer.is-active {',
      '  display: block;',
      '}',
      '.uh-violet-roamer.is-entering {',
      '  opacity: 0;',
      '}',
      '.uh-violet-roamer.is-leaving {',
      '  opacity: 0;',
      '}',
      '.uh-violet-roamer.is-dragging {',
      '  transition: none;',
      '  transform: translateY(-4px);',
      '  cursor: grabbing;',
      '}',
      '.uh-violet-roamer.is-dragging::after {',
      '  width: 42%;',
      '  opacity: 0.42;',
      '  transform: translateX(-50%) translateY(4px) scale(0.82);',
      '}',
      '.uh-violet-roamer:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: 2px;',
      '  border-radius: 12px;',
      '}',
      '.uh-violet-roam-bubble {',
      '  display: none;',
      '  position: absolute;',
      '  bottom: calc(100% + 6px);',
      '  left: 0;',
      '  min-width: 96px;',
      '  max-width: 240px;',
      '  padding: 6px 11px;',
      '  border-radius: 11px;',
      '  background: var(--surface);',
      '  color: var(--fg);',
      '  border: 1px solid var(--border-strong);',
      '  box-shadow: var(--shadow);',
      '  font-size: 12px;',
      '  font-weight: 500;',
      '  line-height: 1.4;',
      '  text-align: center;',
      '  white-space: normal;',
      '  word-break: break-word;',
      '  pointer-events: none;',
      '  z-index: 3;',
      '}',
      '.uh-violet-roam-bubble.is-show {',
      '  display: block;',
      '}',
      '.uh-violet-particle {',
      '  position: fixed;',
      '  width: 8px;',
      '  height: 8px;',
      '  border-radius: 70% 15% 70% 15%;',
      '  pointer-events: none;',
      '  z-index: 1;',
      '  opacity: 0;',
      '  animation: uh-violet-petal 1.4s cubic-bezier(.18,.7,.32,1) forwards;',
      '}',
      '@keyframes uh-violet-petal {',
      '  0% {',
      '    opacity: 0;',
      '    transform: translate(0, 0) scale(0.5) rotate(0deg);',
      '  }',
      '  15% {',
      '    opacity: 0.95;',
      '    transform: translate(calc(var(--uh-dx, 0px) * 0.25), calc(var(--uh-dy, -20px) * 0.25)) scale(1.05) rotate(45deg);',
      '  }',
      '  100% {',
      '    opacity: 0;',
      '    transform: translate(var(--uh-dx, 18px), var(--uh-dy, -48px)) scale(0.45) rotate(var(--uh-rot, 220deg));',
      '  }',
      '}',
      '@media (prefers-reduced-motion: reduce) {',
      '  .uh-violet-stage.is-hero-slot .uh-violet-actor,',
      '  .uh-violet-roamer,',
      '  .uh-violet-roamer::after {',
      '    transition: none;',
      '  }',
      '  .uh-violet-particle {',
      '    display: none !important;',
      '    animation: none !important;',
      '  }',
      '}',
      '.uh-violet-letter {',
      '  display: none;',
      '  position: fixed;',
      '  right: 24px;',
      '  top: 84px;',
      '  width: 316px;',
      '  max-width: calc(100vw - 24px);',
      '  padding: 16px 17px 14px;',
      '  border-radius: 14px;',
      '  background: #fdf8ee;',
      '  color: #3b2f23;',
      '  border: 1px solid #d6c29f;',
      '  box-shadow: 0 18px 40px -10px rgba(45, 32, 16, 0.28), 0 0 0 1px rgba(180, 145, 95, 0.22), inset 0 0 0 3px rgba(253, 248, 238, 0.92), inset 0 0 0 4px rgba(180, 145, 95, 0.20);',
      '  pointer-events: auto;',
      '  z-index: 2147483003;',
      '}',
      '.uh-violet-letter.is-open {',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 10px;',
      '}',
      ':host([data-theme="dark"]) .uh-violet-letter {',
      '  background: #241e18;',
      '  color: #f3e7d3;',
      '  border-color: #6e563a;',
      '  box-shadow: 0 20px 48px -10px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(212, 178, 128, 0.16), inset 0 0 0 3px rgba(36, 30, 24, 0.92), inset 0 0 0 4px rgba(212, 178, 128, 0.14);',
      '}',
      '@media (prefers-color-scheme: dark) {',
      '  :host(:not([data-theme="light"])) .uh-violet-letter {',
      '    background: #241e18;',
      '    color: #f3e7d3;',
      '    border-color: #6e563a;',
      '    box-shadow: 0 20px 48px -10px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(212, 178, 128, 0.16), inset 0 0 0 3px rgba(36, 30, 24, 0.92), inset 0 0 0 4px rgba(212, 178, 128, 0.14);',
      '  }',
      '}',
      '.uh-violet-letter-head {',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 8px;',
      '  padding-bottom: 8px;',
      '  border-bottom: 1px dashed rgba(140, 108, 72, 0.35);',
      '}',
      '.uh-violet-letter-head-left {',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 7px;',
      '  min-width: 0;',
      '  flex: 1 1 auto;',
      '}',
      '.uh-violet-letter-seal {',
      '  position: relative;',
      '  display: inline-block;',
      '  width: 18px;',
      '  height: 18px;',
      '  border-radius: 50%;',
      '  flex-shrink: 0;',
      '  background: radial-gradient(circle at 35% 32%, #a78bfa 0%, #7c3aed 60%, #4c1d95 100%);',
      '  border: 1px solid rgba(180, 145, 95, 0.55);',
      '  box-shadow: 0 1px 3px rgba(76, 29, 149, 0.30), inset 0 0 0 2px rgba(253, 248, 238, 0.30);',
      '}',
      '.uh-violet-letter-seal::after {',
      '  content: "";',
      '  position: absolute;',
      '  left: 50%;',
      '  top: 50%;',
      '  width: 6px;',
      '  height: 6px;',
      '  border-radius: 50%;',
      '  transform: translate(-50%, -50%);',
      '  background: radial-gradient(circle at 35% 35%, #6ee7b7 0%, #10b981 70%, #047857 100%);',
      '}',
      '.uh-violet-letter-title {',
      '  font-size: 13.5px;',
      '  font-weight: 600;',
      '  line-height: 1.4;',
      '  min-width: 0;',
      '  overflow: hidden;',
      '  text-overflow: ellipsis;',
      '  white-space: nowrap;',
      '}',
      '.uh-violet-letter-tag {',
      '  flex-shrink: 0;',
      '  padding: 1px 6px;',
      '  border-radius: 999px;',
      '  border: 1px solid rgba(140, 108, 72, 0.36);',
      '  background: rgba(180, 145, 95, 0.14);',
      '  font-size: 10.5px;',
      '  font-weight: 500;',
      '  line-height: 1.35;',
      '  opacity: 0.88;',
      '}',
      '.uh-violet-letter-close {',
      '  flex-shrink: 0;',
      '  width: 24px;',
      '  height: 24px;',
      '  padding: 0;',
      '  border: 0;',
      '  border-radius: 6px;',
      '  background: transparent;',
      '  color: inherit;',
      '  font-size: 16px;',
      '  line-height: 1;',
      '  cursor: pointer;',
      '  opacity: 0.72;',
      '}',
      '.uh-violet-letter-close:hover {',
      '  opacity: 1;',
      '  background: rgba(140, 108, 72, 0.14);',
      '}',
      '.uh-violet-letter-close:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: 1px;',
      '}',
      '.uh-violet-letter-body {',
      '  margin: 0;',
      '  font-size: 13px;',
      '  font-weight: 400;',
      '  line-height: 1.7;',
      '}',
      '.uh-violet-letter-foot {',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 6px;',
      '  padding-top: 6px;',
      '  font-size: 11.5px;',
      '}',
      '.uh-violet-letter-meta {',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 6px;',
      '  width: 100%;',
      '}',
      '.uh-violet-letter-nav {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  gap: 5px;',
      '}',
      '.uh-violet-letter-progress {',
      '  padding: 1px 7px;',
      '  border-radius: 999px;',
      '  border: 1px solid rgba(140, 108, 72, 0.35);',
      '  font-variant-numeric: tabular-nums;',
      '  opacity: 0.85;',
      '}',
      '.uh-violet-letter-prev,',
      '.uh-violet-letter-next {',
      '  padding: 2px 9px;',
      '  border-radius: 999px;',
      '  border: 1px solid rgba(140, 108, 72, 0.45);',
      '  background: rgba(180, 145, 95, 0.14);',
      '  color: inherit;',
      '  font-size: 11px;',
      '  font-weight: 500;',
      '  line-height: 1.35;',
      '  cursor: pointer;',
      '  white-space: nowrap;',
      '  transition: background 0.14s, border-color 0.14s;',
      '}',
      '.uh-violet-letter-prev:hover,',
      '.uh-violet-letter-next:hover {',
      '  background: rgba(180, 145, 95, 0.26);',
      '  border-color: rgba(140, 108, 72, 0.72);',
      '}',
      '.uh-violet-letter-prev:focus-visible,',
      '.uh-violet-letter-next:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: 1px;',
      '}',
      '.uh-violet-letter-sign {',
      '  opacity: 0.82;',
      '  white-space: nowrap;',
      '  align-self: flex-end;',
      '}',
      '.uh-violet-menu {',
      '  display: none;',
      '  position: fixed;',
      '  z-index: 2147483004;',
      '  min-width: 152px;',
      '  max-height: calc(100vh - 16px);',
      '  overflow-y: auto;',
      '  padding: 5px;',
      '  border-radius: 12px;',
      '  background: var(--surface);',
      '  color: var(--fg);',
      '  border: 1px solid var(--border-strong);',
      '  box-shadow: var(--shadow);',
      '  pointer-events: auto;',
      '}',
      '.uh-violet-menu.is-open {',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 1px;',
      '}',
      '.uh-violet-menu-sep {',
      '  height: 1px;',
      '  margin: 3px 6px;',
      '  background: var(--border);',
      '  flex-shrink: 0;',
      '}',
      '.uh-violet-menu-item {',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 8px;',
      '  width: 100%;',
      '  padding: 5px 10px;',
      '  border: 0;',
      '  border-radius: 8px;',
      '  background: transparent;',
      '  color: var(--fg);',
      '  font-size: 12px;',
      '  font-weight: 500;',
      '  line-height: 1.35;',
      '  text-align: left;',
      '  cursor: pointer;',
      '  white-space: nowrap;',
      '}',
      '.uh-violet-menu-item:hover {',
      '  background: var(--surface-hover);',
      '  color: var(--accent);',
      '}',
      '.uh-violet-menu-item.is-checked {',
      '  color: var(--accent-fg);',
      '}',
      '.uh-violet-menu-check {',
      '  font-size: 11px;',
      '  opacity: 0;',
      '  color: var(--accent);',
      '}',
      '.uh-violet-menu-item.is-checked .uh-violet-menu-check {',
      '  opacity: 1;',
      '}',
      '.uh-violet-menu-item.is-danger {',
      '  color: var(--err);',
      '}',
      '.uh-violet-menu-item.is-danger:hover {',
      '  background: var(--err-bg);',
      '  color: var(--err);',
      '}',
      '.uh-violet-menu-item:focus-visible {',
      '  outline: 2px solid var(--accent);',
      '  outline-offset: -1px;',
      '}',
      '@media (forced-colors: active) {',
      '  .uh-violet-stage.is-collapsed .uh-violet-actor,',
      '  .uh-violet-bubble,',
      '  .uh-violet-roam-bubble,',
      '  .uh-violet-away-tag,',
      '  .uh-violet-letter,',
      '  .uh-violet-letter-prev,',
      '  .uh-violet-letter-next,',
      '  .uh-violet-letter-tag,',
      '  .uh-violet-menu {',
      '    border: 1px solid CanvasText;',
      '  }',
      '  .uh-hero-pet-slot.is-snap-target,',
      '  .uh-violet-away-tag.is-snap-target {',
      '    border: 2px dashed Highlight;',
      '  }',
      '  .uh-violet-dot {',
      '    border: 1px solid CanvasText;',
      '  }',
      '}'
    ].join('\n');
  }

  function createUnipusVioletPet(opts) {
    const cfg = opts || {};
    const shadow = cfg.shadow;
    const host = cfg.host;
    const card = cfg.card;
    const petSlot = cfg.petSlot || null;
    if (!shadow || !host || !card || typeof document === 'undefined') {
      return null;
    }

    const doc = card.ownerDocument || document;
    const getNow = typeof cfg.getNow === 'function' ? cfg.getNow : function () { return new Date(); };

    function safeGetNow() {
      try {
        const d = getNow();
        if (d && typeof d.getHours === 'function' && typeof d.getMinutes === 'function') {
          if (typeof d.getTime !== 'function' || !isNaN(d.getTime())) return d;
        }
        if (typeof d === 'number' || typeof d === 'string') {
          const parsed = new Date(d);
          if (!isNaN(parsed.getTime())) return parsed;
        }
      } catch (e) { /* ignore */ }
      return new Date();
    }

    function isReducedMotion() {
      if (typeof cfg.prefersReducedMotion === 'function') {
        try { return !!cfg.prefersReducedMotion(); } catch (e) { return false; }
      }
      if (cfg.prefersReducedMotion !== undefined) {
        return !!cfg.prefersReducedMotion;
      }
      try {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
          return !!(mq && mq.matches);
        }
      } catch (e) { /* ignore */ }
      return false;
    }

    // 注入独立样式表（不修改 host.style.cssText，不破坏既有首节点 <style> 查询）
    let styleEl = shadow.querySelector ? shadow.querySelector('style.uh-violet-style') : null;
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.className = 'uh-violet-style';
      styleEl.textContent = buildPetCss();
      shadow.appendChild(styleEl);
    }

    const stage = doc.createElement('div');
    stage.className = 'uh-violet-stage';

    const actor = doc.createElement('div');
    actor.className = 'uh-violet-actor';
    actor.setAttribute('role', 'button');
    actor.setAttribute('tabindex', '0');
    actor.setAttribute('aria-label', '薇尔莉特伴读挂件');

    const sprite = doc.createElement('div');
    sprite.className = 'uh-violet-sprite';
    const spriteUrl = getSpriteUrl();
    // CSS 兜底背景图（无 Canvas / 图片未加载完时保持零空白；Canvas 绘制成功后清空以防双重渲染发虚）
    const spriteBgCss = spriteUrl ? ('url("' + spriteUrl.replace(/["\\]/g, '\\$&') + '")') : 'none';
    sprite.style.backgroundImage = spriteBgCss;

    // HiDPI 超清 Canvas（物理像素级绘制），与自由态本体共享同一张预加载精灵图
    const spriteCanvas = doc.createElement('canvas');
    spriteCanvas.className = 'uh-violet-canvas';
    spriteCanvas.setAttribute('aria-hidden', 'true');
    sprite.appendChild(spriteCanvas);
    let spriteImg = null;
    let canvasActive = false;
    if (spriteUrl && typeof Image === 'function') {
      try {
        spriteImg = new Image();
        spriteImg.decoding = 'async';
        spriteImg.onload = function () {
          if (destroyed || !enabled) return;
          renderFrame();
          if (paradeActive || detached) {
            renderRoamerFrame();
          }
        };
        spriteImg.src = spriteUrl;
      } catch (e) {
        spriteImg = null;
      }
    }

    const tray = doc.createElement('div');
    tray.className = 'uh-violet-tray';
    const dot = doc.createElement('span');
    dot.className = 'uh-violet-dot';
    tray.appendChild(dot);

    const bubble = doc.createElement('div');
    bubble.className = 'uh-violet-bubble';
    bubble.style.display = 'none';

    const awayTag = doc.createElement('button');
    awayTag.type = 'button';
    awayTag.className = 'uh-violet-away-tag';
    const awayIcon = doc.createElement('span');
    awayIcon.className = 'uh-violet-away-icon';
    awayIcon.setAttribute('aria-hidden', 'true');
    awayIcon.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.5L8 2.5l5.5 5"/><path d="M4.5 6.8v6.2h7V6.8"/></svg>';
    const awayLabel = doc.createElement('span');
    awayLabel.className = 'uh-violet-away-text';
    awayLabel.textContent = '出门透透气了…';
    awayTag.appendChild(awayIcon);
    awayTag.appendChild(awayLabel);
    awayTag.title = '点击立刻召回薇尔莉特';
    awayTag.setAttribute('aria-label', '出门透透气了，点击立刻召回薇尔莉特');
    awayTag.style.display = 'none';

    actor.appendChild(sprite);
    actor.appendChild(tray);
    actor.appendChild(bubble);
    stage.appendChild(actor);
    stage.appendChild(awayTag);

    // 全屏透明演出 / 自由悬浮层与外出薇尔莉特本体（挂在 shadow 根下，绝不拦截网页点击）
    const roamLayer = doc.createElement('div');
    roamLayer.className = 'uh-violet-roam-layer';

    let roamScaleIndex = readScaleIndexFromStorage();
    function getRoamDim() {
      return ROAM_SCALES[roamScaleIndex] || ROAM_SCALES[DEFAULT_ROAM_SCALE_INDEX];
    }

    const roamer = doc.createElement('div');
    roamer.className = 'uh-violet-roamer';
    roamer.setAttribute('role', 'button');
    roamer.setAttribute('tabindex', '0');
    roamer.setAttribute('aria-label', '外出散步的薇尔莉特，点击召回');
    roamer.style.display = 'none';
    const initDim = getRoamDim();
    roamer.style.width = initDim.w + 'px';
    roamer.style.height = initDim.h + 'px';
    roamer.style.backgroundSize = initDim.sheetW + 'px ' + initDim.sheetH + 'px';
    roamer.style.backgroundImage = spriteBgCss;

    const roamCanvas = doc.createElement('canvas');
    roamCanvas.className = 'uh-violet-canvas';
    roamCanvas.setAttribute('aria-hidden', 'true');

    const roamBubble = doc.createElement('div');
    roamBubble.className = 'uh-violet-roam-bubble';
    roamBubble.style.display = 'none';

    roamer.appendChild(roamCanvas);
    roamer.appendChild(roamBubble);
    roamLayer.appendChild(roamer);
    shadow.appendChild(roamLayer);

    // 迷你信笺卡（淡羊皮纸风格，挂载在 shadow 根下，支持 60 封来信翻阅）
    const letterCard = doc.createElement('div');
    letterCard.className = 'uh-violet-letter';
    letterCard.setAttribute('role', 'dialog');
    letterCard.setAttribute('aria-label', '自动手记人偶的来信');
    letterCard.style.display = 'none';

    const letterHead = doc.createElement('div');
    letterHead.className = 'uh-violet-letter-head';
    const letterHeadLeft = doc.createElement('div');
    letterHeadLeft.className = 'uh-violet-letter-head-left';
    const letterSeal = doc.createElement('span');
    letterSeal.className = 'uh-violet-letter-seal';
    letterSeal.setAttribute('aria-hidden', 'true');
    const letterTitle = doc.createElement('div');
    letterTitle.className = 'uh-violet-letter-title';
    const letterTag = doc.createElement('span');
    letterTag.className = 'uh-violet-letter-tag';
    letterTag.textContent = '远方来信';
    letterHeadLeft.appendChild(letterSeal);
    letterHeadLeft.appendChild(letterTitle);
    letterHeadLeft.appendChild(letterTag);

    const letterCloseBtn = doc.createElement('button');
    letterCloseBtn.type = 'button';
    letterCloseBtn.className = 'uh-violet-letter-close';
    letterCloseBtn.textContent = '×';
    letterCloseBtn.title = '关闭信笺';
    letterCloseBtn.setAttribute('aria-label', '关闭信笺');
    letterHead.appendChild(letterHeadLeft);
    letterHead.appendChild(letterCloseBtn);

    const letterBody = doc.createElement('p');
    letterBody.className = 'uh-violet-letter-body';

    const letterFoot = doc.createElement('div');
    letterFoot.className = 'uh-violet-letter-foot';
    const letterMeta = doc.createElement('div');
    letterMeta.className = 'uh-violet-letter-meta';
    const letterProgress = doc.createElement('span');
    letterProgress.className = 'uh-violet-letter-progress';
    const letterNav = doc.createElement('div');
    letterNav.className = 'uh-violet-letter-nav';
    const letterPrevBtn = doc.createElement('button');
    letterPrevBtn.type = 'button';
    letterPrevBtn.className = 'uh-violet-letter-prev';
    letterPrevBtn.textContent = '← 上一封';
    letterPrevBtn.title = '翻阅上一封来信';
    letterPrevBtn.setAttribute('aria-label', '翻阅上一封来信');
    const letterNextBtn = doc.createElement('button');
    letterNextBtn.type = 'button';
    letterNextBtn.className = 'uh-violet-letter-next';
    letterNextBtn.textContent = '换一封 →';
    letterNextBtn.title = '翻阅下一封来信';
    letterNextBtn.setAttribute('aria-label', '翻阅下一封来信');
    letterNav.appendChild(letterPrevBtn);
    letterNav.appendChild(letterNextBtn);
    letterMeta.appendChild(letterProgress);
    letterMeta.appendChild(letterNav);

    const letterSign = doc.createElement('span');
    letterSign.className = 'uh-violet-letter-sign';
    letterSign.textContent = '—— 自动手记人偶 · 薇尔莉特';
    letterFoot.appendChild(letterMeta);
    letterFoot.appendChild(letterSign);

    letterCard.appendChild(letterHead);
    letterCard.appendChild(letterBody);
    letterCard.appendChild(letterFoot);
    shadow.appendChild(letterCard);

    // 3 分组 15 项右键交互菜单（直接挂载在 shadow 根下，防止被 .uh-card overflow: hidden 裁切）
    const menu = doc.createElement('div');
    menu.className = 'uh-violet-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '薇尔莉特挂件菜单');
    menu.style.display = 'none';

    function makeMenuItem(action, label, optsItem) {
      const o = optsItem || {};
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = o.danger ? 'uh-violet-menu-item is-danger' : 'uh-violet-menu-item';
      btn.setAttribute('role', o.checkable ? 'menuitemcheckbox' : 'menuitem');
      btn.dataset.action = action;
      const textSpan = doc.createElement('span');
      textSpan.className = 'uh-violet-menu-label';
      textSpan.textContent = label;
      btn.appendChild(textSpan);
      if (o.checkable) {
        const chk = doc.createElement('span');
        chk.className = 'uh-violet-menu-check';
        chk.textContent = '✓';
        chk.setAttribute('aria-hidden', 'true');
        btn.appendChild(chk);
      }
      return btn;
    }

    function makeMenuSep() {
      const sep = doc.createElement('div');
      sep.className = 'uh-violet-menu-sep';
      sep.setAttribute('role', 'separator');
      return sep;
    }

    // 分组 1：动作区（含手动「散步走一走」）
    const itemWave = makeMenuItem('wave', '挥手');
    const itemJump = makeMenuItem('jump', '跳跃');
    const itemNod = makeMenuItem('nod', '点头');
    const itemListen = makeMenuItem('listen', '聆听');
    const itemSmile = makeMenuItem('smile', '微笑');
    const itemThink = makeMenuItem('think', '思考');
    const itemLook = makeMenuItem('look', '专注看我');
    const itemWalk = makeMenuItem('walk', '散步走一走');
    // 分组 2：陪伴与互动区
    const itemLetter = makeMenuItem('letter', '读一封来信');
    const itemAutoRoam = makeMenuItem('autoroam', '自由散步', { checkable: true });
    const itemDetach = makeMenuItem('detach', '出来透透气');
    // 分组 3：尺寸与显示区
    const itemZoomIn = makeMenuItem('zoom-in', '放大');
    const itemZoomOut = makeMenuItem('zoom-out', '缩小');
    const itemZoomReset = makeMenuItem('zoom-reset', '还原大小');
    const itemHide = makeMenuItem('hide', '隐藏挂件', { danger: true });

    menu.appendChild(itemWave);
    menu.appendChild(itemJump);
    menu.appendChild(itemNod);
    menu.appendChild(itemListen);
    menu.appendChild(itemSmile);
    menu.appendChild(itemThink);
    menu.appendChild(itemLook);
    menu.appendChild(itemWalk);
    menu.appendChild(makeMenuSep());
    menu.appendChild(itemLetter);
    menu.appendChild(itemAutoRoam);
    menu.appendChild(itemDetach);
    menu.appendChild(makeMenuSep());
    menu.appendChild(itemZoomIn);
    menu.appendChild(itemZoomOut);
    menu.appendChild(itemZoomReset);
    menu.appendChild(itemHide);
    shadow.appendChild(menu);

    // 洗牌袋实例（保证整轮台词不重复、跨轮交界不连重）
    const actionBags = Object.create(null);
    for (let i = 0; i < CLICK_ACTIONS.length; i++) {
      actionBags[CLICK_ACTIONS[i].action] = createShuffleBag(CLICK_ACTIONS[i].phrases, { pinFirst: true });
    }
    const shyBag = createShuffleBag(SHY_PHRASES, { pinFirst: true });
    const patBag = createShuffleBag(PAT_PHRASES, { pinFirst: true });
    const dragStartBag = createShuffleBag(DRAG_START_PHRASES, { pinFirst: true });
    const dragDropBag = createShuffleBag(DRAG_DROP_PHRASES, { pinFirst: true });
    const autoRoamBag = createShuffleBag(AUTO_ROAM_PHRASES, { pinFirst: true });
    const attachBag = createShuffleBag(ATTACH_PHRASES, { pinFirst: true });
    const timeBags = {
      morning: createShuffleBag(TIME_GREETINGS.morning, { pinFirst: true }),
      afternoon: createShuffleBag(TIME_GREETINGS.afternoon, { pinFirst: true }),
      evening: createShuffleBag(TIME_GREETINGS.evening, { pinFirst: true }),
      night: createShuffleBag(TIME_GREETINGS.night, { pinFirst: true })
    };
    const score100Bag = createShuffleBag(SCORE_100_PHRASES, { pinFirst: true });
    const score98Bag = createShuffleBag(SCORE_98_PHRASES, { pinFirst: true });
    const milestoneBags = {
      3: createShuffleBag(MILESTONE_PHRASES[3], { pinFirst: true }),
      5: createShuffleBag(MILESTONE_PHRASES[5], { pinFirst: true }),
      8: createShuffleBag(MILESTONE_PHRASES[8], { pinFirst: true })
    };
    const themeDarkBag = createShuffleBag(THEME_DARK_PHRASES, { pinFirst: true });
    const themeLightBag = createShuffleBag(THEME_LIGHT_PHRASES, { pinFirst: true });
    const themeSpamBag = createShuffleBag(THEME_SPAM_PHRASES, { pinFirst: true });
    const modeAiBag = createShuffleBag(MODE_AI_PHRASES, { pinFirst: true });
    const modeBasicBag = createShuffleBag(MODE_BASIC_PHRASES, { pinFirst: true });
    const thinkBag = createShuffleBag(THINK_PHRASES, { pinFirst: true });
    const breezeBag = createShuffleBag(PARADE_BREEZE_PHRASES, { pinFirst: true });

    // 状态变量
    let destroyed = false;
    let enabled = cfg.initialEnabled !== undefined ? !!cfg.initialEnabled : true;
    // 自由散步：首次默认开启；仅当本地存储显式为 '0' 时关闭（不依赖 cfg.initialWalk，避免被宿主未设置时的 false 覆盖）
    let walkEnabled = readWalkEnabledFromStorage();
    let hostVisible = typeof cfg.isHostHidden === 'function' ? !cfg.isHostHidden() : (host.style.display !== 'none');

    let placement = petSlot ? 'hero-slot' : 'top-edge';
    let detached = false;
    let mode = 'idle';
    let row = 0;
    let frame = 0;
    let loopsLeft = -1;
    let jumpTick = 0;
    let jumpOffset = 0;
    let thinkTick = 0;
    let lookTick = 0;
    let lookLimitTicks = MANUAL_LOOK_TICKS;
    let idleTicks = 0;
    let nextWalkTick = HERO_WALK_MIN_TICKS + Math.floor(Math.random() * HERO_WALK_RAND_TICKS);
    let walkX = null;
    let targetX = 0;
    let lastCardWidth = DEFAULT_CARD_W;
    let heroWidth = 90;
    let heroHeight = 98;
    let heroSlotWidth = 126;
    let heroInnerWidth = 114;
    let heroSlotHeight = 106;
    let heroWalkX = null;
    let heroTargetX = 0;
    let heroWalkQueue = [];
    let manualWalkActive = false;
    let cardResizeObserver = null;
    let autoRoamTargetX = 0;
    let autoRoamNextTick = DETACH_WALK_MIN_TICKS + Math.floor(Math.random() * DETACH_WALK_RAND_TICKS);
    let autoRoamWalkSeq = 0;

    let isRunning = false;
    let runningText = '';
    let celebrating = false;
    let clickIdx = 0;
    let manualThinkBubble = '';
    let hoverGreetToggle = false;
    let idleMicroToggle = false;
    let lastHoverGreetAt = null;

    let bubbleText = '';
    let bubbleUntil = 0;
    let bubbleTimer = null;
    let celebrateTimer = null;
    let timerId = null;
    let menuOpen = false;
    let globalBound = false;

    let hasMouse = false;
    let mouseX = 0;
    let mouseY = 0;

    // 彩蛋状态与统计
    let pokeTimestamps = [];
    let lastShyAt = null;

    let patAnchorX = 0;
    let patExtremeX = 0;
    let patDir = 0;
    let patReversals = [];
    let lastPatAt = null;

    let totalClicks = readClicksFromStorage();
    let collectedLetters = readCollectedLettersFromStorage();
    let letterCycleIdx = 0;
    let currentLetterIdx = 0;
    let letterOpen = false;

    let themeToggleTimestamps = [];
    let lastThemeSpamAt = null;
    let timeGreetChecked = false;
    let sessionSubmits = 0;
    let lastEasterEgg = '';

    // 外出演出 / 自由态坐标与阶段
    let paradeActive = false;
    let paradePhase = 'idle';
    let paradeStyle = 'breeze';
    let paradeTheme = 'violet';
    let paradeText = '';
    let paradeBurstCount = 8;
    let paradePerformTick = 0;
    let paradePerformTotal = ROAM_PERFORM_TICKS;
    let paradeWalkTick = 0;
    let paradeLeaveTicks = 0;
    let paradeSeq = 0;
    let roamerStartX = 0;
    let roamerTargetX = 0;
    let roamerX = 0;
    let roamerY = 0;
    let roamRow = 0;
    let roamFrame = 0;
    let roamJumpOffset = 0;

    let roamEnterTimer = null;
    const particleTimers = new Set();

    // 面板/耳标按下追踪（收起态拖动、展开态长按/拖出变身）
    let pressBound = false;
    let pressActive = false;
    let pressMode = '';
    let pressPointerId = null;
    let pressUsedPointer = false;
    let pressDownX = 0;
    let pressDownY = 0;
    let pressMoved = false;
    let pressResetTimer = null;

    let longPressTimer = null;
    let lpTriggered = false;
    let lpResetTimer = null;

    // 自由态本体拖拽/长按追踪
    let roamPressBound = false;
    let roamPressActive = false;
    let roamDragging = false;
    let roamDragMoved = false;
    let roamPointerId = null;
    let roamUsedPointer = false;
    let roamDownX = 0;
    let roamDownY = 0;
    let roamGrabOffX = 0;
    let roamGrabOffY = 0;
    let roamPressResetTimer = null;

    let roamLongPressTimer = null;
    let roamLpTriggered = false;
    let roamLpResetTimer = null;
    let roamShieldHeld = false;

    function acquireDragShieldOnce() {
      if (roamShieldHeld) return;
      roamShieldHeld = true;
      if (typeof cfg.onAcquireDragShield === 'function') {
        try { cfg.onAcquireDragShield(); } catch (err) { /* ignore */ }
      }
    }

    function releaseDragShieldOnce() {
      if (!roamShieldHeld) return;
      roamShieldHeld = false;
      if (typeof cfg.onReleaseDragShield === 'function') {
        try { cfg.onReleaseDragShield(); } catch (err) { /* ignore */ }
      }
    }

    // 拖拽移动行走动画追踪
    let dragWalkActive = false;
    let dragLastX = 0;
    let dragLastY = 0;
    let dragStepDist = 0;
    let dragWalkRow = 1;
    let dragLastMoveAt = 0;
    let dragLastFrameAt = 0;
    let dragPauseTimer = null;

    function getViewportSize() {
      const vw = (typeof window !== 'undefined' && isFinite(window.innerWidth) && window.innerWidth > 0) ? window.innerWidth : 1280;
      const vh = (typeof window !== 'undefined' && isFinite(window.innerHeight) && window.innerHeight > 0) ? window.innerHeight : 800;
      return { vw: vw, vh: vh };
    }

    function clampRoamPos(x, y, dimOpt) {
      const vp = getViewportSize();
      const d = dimOpt || getRoamDim();
      const maxX = Math.max(ROAM_EDGE_PAD, vp.vw - d.w - ROAM_EDGE_PAD);
      const maxY = Math.max(ROAM_EDGE_PAD, vp.vh - d.h - ROAM_EDGE_PAD);
      return {
        x: Math.round(Math.max(ROAM_EDGE_PAD, Math.min(maxX, isFinite(x) ? x : ROAM_EDGE_PAD))),
        y: Math.round(Math.max(ROAM_EDGE_PAD, Math.min(maxY, isFinite(y) ? y : ROAM_EDGE_PAD)))
      };
    }

    function updateAwayTagDisplay() {
      if (detached) {
        awayTag.classList.add('is-detached');
        awayTag.classList.remove('is-parade');
        awayLabel.textContent = '在外面陪您 · 点此回家';
        awayTag.title = '点击让薇尔莉特回到面板';
        awayTag.setAttribute('aria-label', '薇尔莉特在外面陪您，点击立刻回家');
      } else {
        awayTag.classList.remove('is-detached');
        awayTag.classList.toggle('is-parade', !!paradeActive);
        awayLabel.textContent = '出门透透气了…';
        awayTag.title = '点击立刻召回薇尔莉特';
        awayTag.setAttribute('aria-label', '出门透透气了，点击立刻召回薇尔莉特');
      }
    }

    function setSnapTargetHighlight(active) {
      const on = !!active;
      if (petSlot && petSlot.classList) {
        petSlot.classList.toggle('is-snap-target', on);
      }
      if (awayTag && awayTag.classList) {
        awayTag.classList.toggle('is-snap-target', on);
      }
    }

    function updateRoamerAria() {
      if (detached) {
        roamer.setAttribute('aria-label', '自由陪伴的薇尔莉特，可拖动、滚轮缩放或右键打开菜单');
        roamer.title = '拖拽可移动，滚轮可缩放，拖回面板或右键可回家';
      } else {
        roamer.setAttribute('aria-label', '外出散步的薇尔莉特，点击召回');
        roamer.title = '点击让薇尔莉特回到面板';
      }
    }

    function clearRoamEnterTimer() {
      if (roamEnterTimer) {
        clearTimeout(roamEnterTimer);
        roamEnterTimer = null;
      }
    }

    function triggerRoamerEnterTransition() {
      clearRoamEnterTimer();
      roamer.classList.remove('is-leaving');
      if (isReducedMotion()) {
        roamer.classList.remove('is-entering');
        return;
      }
      roamer.classList.add('is-entering');
      roamEnterTimer = setTimeout(function () {
        roamEnterTimer = null;
        if (!destroyed && (paradeActive || detached)) {
          roamer.classList.remove('is-entering');
          renderRoamerFrame();
        }
      }, 16);
    }

    function mountStageInto(parentEl) {
      if (!parentEl || stage.parentElement === parentEl) return;
      parentEl.appendChild(stage);
    }

    function getCardWidth() {
      const cr = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null;
      if (cr && isFinite(cr.width) && cr.width > 0 && !(card.classList && card.classList.contains('collapsed'))) {
        return cr.width;
      }
      const sw = parseFloat(card.style && card.style.width);
      if (isFinite(sw) && sw > 0) return sw;
      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      if (hr && isFinite(hr.width) && hr.width > 0) return hr.width;
      return lastCardWidth || DEFAULT_CARD_W;
    }

    function computeHeroLayout(rawCardW) {
      const w = isFinite(rawCardW) && rawCardW > 0 ? rawCardW : DEFAULT_CARD_W;
      const cardW = Math.max(320, Math.min(760, w));
      const charW = Math.round(Math.max(76, Math.min(168, 72 + (cardW - 340) * 0.24)));
      const charH = Math.round(charW * 208 / 192);
      const slotW = Math.round(Math.min(cardW * 0.42, charW + Math.max(24, Math.round((cardW - 340) * 0.16) + 24)));
      const slotH = charH + 34;
      return { cardW: cardW, charW: charW, charH: charH, slotW: slotW, slotH: slotH };
    }

    function clampHeroWalkX(x, innerWOpt, charWOpt) {
      const innerW = isFinite(innerWOpt) && innerWOpt > 0 ? innerWOpt : heroInnerWidth;
      const charW = isFinite(charWOpt) && charWOpt > 0 ? charWOpt : heroWidth;
      const centerX = Math.round(Math.max(0, (innerW - charW) / 2));
      const pad = Math.min(HERO_WALK_PAD_X, Math.floor(Math.max(0, innerW - charW) / 2));
      const minX = pad;
      const maxX = Math.max(minX, innerW - charW - pad);
      if (x === null || !isFinite(x)) {
        return Math.max(minX, Math.min(maxX, centerX));
      }
      return Math.round(Math.max(minX, Math.min(maxX, x)));
    }

    function updateHeroDimensions() {
      const prevInnerWidth = heroInnerWidth;
      const prevHeroWidth = heroWidth;
      const cardW = getCardWidth();
      lastCardWidth = cardW;
      const lay = computeHeroLayout(cardW);
      heroWidth = lay.charW;
      heroHeight = lay.charH;
      heroSlotWidth = lay.slotW;
      heroSlotHeight = lay.slotH;
      // .uh-hero-pet-slot 采用 border-box 且左右各 6px 内边距，舞台可用内容宽度需扣除 12px
      heroInnerWidth = Math.max(heroWidth, heroSlotWidth - HERO_SLOT_PAD_X * 2);
      const centerX = clampHeroWalkX(null, heroInnerWidth, heroWidth);
      if (heroWalkX === null || !(mode === 'walk' && placement === 'hero-slot')) {
        heroWalkX = centerX;
      } else {
        const prevTravel = Math.max(1, prevInnerWidth - prevHeroWidth);
        const nextTravel = Math.max(0, heroInnerWidth - heroWidth);
        const scalePos = function (pos) {
          const ratio = Math.max(0, Math.min(1, (isFinite(pos) ? pos : centerX) / prevTravel));
          return clampHeroWalkX(Math.round(ratio * nextTravel), heroInnerWidth, heroWidth);
        };
        heroWalkX = scalePos(heroWalkX);
        heroTargetX = scalePos(heroTargetX);
        for (let i = 0; i < heroWalkQueue.length; i++) {
          heroWalkQueue[i] = scalePos(heroWalkQueue[i]);
        }
      }
      if (petSlot && petSlot.style) {
        petSlot.style.width = heroSlotWidth + 'px';
        petSlot.style.flexBasis = heroSlotWidth + 'px';
        petSlot.style.minHeight = heroSlotHeight + 'px';
      }
      stage.style.width = heroInnerWidth + 'px';
      stage.style.height = heroHeight + 'px';
      // 供气泡定位使用：右对齐到槽位内容区右边界，宽度不超过内容区，避免压到左侧标题文字
      try {
        stage.style.setProperty('--hero-slot-w', heroInnerWidth + 'px');
        stage.style.setProperty('--hero-char-w', heroWidth + 'px');
      } catch (e) { /* ignore */ }
    }

    function clearPetSlotInlineSizing() {
      if (petSlot && petSlot.style) {
        petSlot.style.width = '';
        petSlot.style.flexBasis = '';
        petSlot.style.minHeight = '';
      }
      stage.style.width = '';
      stage.style.height = '';
    }

    function drawCrispSprite(canvasEl, containerEl, cssW, cssH, safeCol, safeRow, sheetW, sheetH) {
      containerEl.style.backgroundSize = sheetW + 'px ' + sheetH + 'px';
      containerEl.style.backgroundPosition = (-safeCol * cssW) + 'px ' + (-safeRow * cssH) + 'px';
      if (
        spriteImg &&
        spriteImg.complete &&
        spriteImg.naturalWidth > 0 &&
        canvasEl &&
        typeof canvasEl.getContext === 'function'
      ) {
        let ctx = null;
        try {
          ctx = canvasEl.getContext('2d');
        } catch (e) {
          ctx = null;
        }
        if (ctx) {
          const rawDpr = (typeof window !== 'undefined' && isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0)
            ? Number(window.devicePixelRatio)
            : 1;
          const dpr = Math.max(1, Math.min(3, rawDpr));
          const physW = Math.round(cssW * dpr);
          const physH = Math.round(cssH * dpr);
          if (canvasEl.width !== physW) canvasEl.width = physW;
          if (canvasEl.height !== physH) canvasEl.height = physH;
          ctx.clearRect(0, 0, physW, physH);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(
            spriteImg,
            safeCol * SRC_CELL_W,
            safeRow * SRC_CELL_H,
            SRC_CELL_W,
            SRC_CELL_H,
            0,
            0,
            physW,
            physH
          );
          containerEl.style.backgroundImage = 'none';
          canvasActive = true;
          return true;
        }
      }
      canvasActive = false;
      containerEl.style.backgroundImage = spriteBgCss;
      return false;
    }

    function clampWalkX(x, cardWOpt) {
      const w = isFinite(cardWOpt) && cardWOpt > 0 ? cardWOpt : getCardWidth();
      const maxX = Math.max(WALK_MIN_X, w - WALK_MARGIN_R);
      const val = isFinite(x) ? x : (w - INIT_MARGIN_R);
      return Math.max(WALK_MIN_X, Math.min(maxX, val));
    }

    function clearAllParticles() {
      particleTimers.forEach(function (tid) {
        clearTimeout(tid);
      });
      particleTimers.clear();
      if (typeof roamLayer.querySelectorAll === 'function') {
        const nodes = roamLayer.querySelectorAll('.uh-violet-particle');
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          if (n && typeof n.remove === 'function') n.remove();
          else if (n && n.parentElement) n.parentElement.removeChild(n);
        }
      }
    }

    function spawnParticles(container, theme, count, originX, originY, avoidBox) {
      if (destroyed || !enabled || !hostVisible || isReducedMotion() || !container) return 0;
      const n = Math.max(1, Math.min(20, Number(count) || 8));

      const t = String(theme || 'violet').toLowerCase();
      let palette = ['#a78bfa', '#f59e0b', '#c4b5fd'];
      if (t === 'pink' || t === 'shy') {
        palette = ['#f472b6', '#a78bfa', '#fbcfe8'];
      } else if (t === 'gold' || t === 'warm' || t === 'night' || t === 'morning') {
        palette = ['#f59e0b', '#fbbf24', '#a78bfa'];
      } else if (t === 'breeze') {
        palette = ['#a78bfa', '#f472b6', '#f59e0b'];
      }

      if (typeof container.querySelectorAll === 'function') {
        const existing = container.querySelectorAll('.uh-violet-particle');
        if (existing.length + n > PARTICLE_MAX_DOM) {
          const toDrop = existing.length + n - PARTICLE_MAX_DOM;
          for (let k = 0; k < toDrop && k < existing.length; k++) {
            const old = existing[k];
            if (old && typeof old.remove === 'function') old.remove();
            else if (old && old.parentElement) old.parentElement.removeChild(old);
          }
        }
      }

      const box = avoidBox || ((paradeActive || detached)
        ? { x: roamerX, y: roamerY, w: getRoamDim().w, h: getRoamDim().h }
        : null);

      let cx = isFinite(originX) ? Number(originX) : NaN;
      let cy = isFinite(originY) ? Number(originY) : NaN;
      if ((!isFinite(cx) || !isFinite(cy)) && !box) {
        const c = getActorCenter();
        cx = c ? c.x : 200;
        cy = c ? c.y : 200;
      }

      for (let i = 0; i < n; i++) {
        const p = doc.createElement('span');
        p.className = 'uh-violet-particle';
        let px;
        let py;
        let dx;
        let dy;
        const rot = 150 + (i % 5) * 45;

        if (box) {
          // 优雅避脸：粒子自角色身侧与裙摆下方柔和飘散，绝不从面部中心硬炸
          const slot = i % 3;
          if (slot === 0) {
            px = box.x + box.w * (0.14 + (i % 2) * 0.06);
            py = box.y + box.h * (0.64 + (i % 3) * 0.09);
            dx = -(18 + (i % 4) * 9);
            dy = -(10 + (i % 3) * 7);
          } else if (slot === 1) {
            px = box.x + box.w * (0.80 + (i % 2) * 0.06);
            py = box.y + box.h * (0.64 + (i % 3) * 0.09);
            dx = 18 + (i % 4) * 9;
            dy = -(10 + (i % 3) * 7);
          } else {
            px = box.x + box.w * (0.30 + ((i * 19) % 41) / 100);
            py = box.y + box.h * (0.80 + (i % 2) * 0.08);
            dx = (i % 2 === 0 ? -1 : 1) * (10 + (i % 4) * 7);
            dy = 12 + (i % 3) * 7;
          }
        } else {
          const angle = -Math.PI + (i / n) * Math.PI * 2 + 0.35;
          const radius = 26 + (i % 4) * 11;
          px = cx;
          py = cy;
          dx = Math.round(Math.cos(angle) * radius);
          dy = Math.round(Math.sin(angle) * radius - 18);
        }

        p.style.left = Math.round(px) + 'px';
        p.style.top = Math.round(py) + 'px';
        p.style.backgroundColor = palette[i % palette.length];
        if (typeof p.style.setProperty === 'function') {
          p.style.setProperty('--uh-dx', Math.round(dx) + 'px');
          p.style.setProperty('--uh-dy', Math.round(dy) + 'px');
          p.style.setProperty('--uh-rot', rot + 'deg');
        }
        container.appendChild(p);

        const tid = setTimeout(function () {
          particleTimers.delete(tid);
          if (typeof p.remove === 'function') p.remove();
          else if (p.parentElement) p.parentElement.removeChild(p);
        }, PARTICLE_DURATION_MS);
        particleTimers.add(tid);
      }
      return n;
    }

    function spawnRoamerParticles(theme, count) {
      const d = getRoamDim();
      return spawnParticles(roamLayer, theme, count, undefined, undefined, {
        x: roamerX,
        y: roamerY,
        w: d.w,
        h: d.h
      });
    }

    function spawnActorParticles(theme, count) {
      if (detached || paradeActive) {
        return spawnRoamerParticles(theme, count);
      }
      const c = getActorCenter();
      return spawnParticles(roamLayer, theme, count, c ? c.x : undefined, c ? c.y : undefined);
    }

    function renderRoamerFrame() {
      if (!paradeActive && !detached) return;
      const d = getRoamDim();
      const activeRow = detached ? row : roamRow;
      const activeFrame = detached ? frame : roamFrame;
      const activeJump = detached ? jumpOffset : roamJumpOffset;
      const safeRow = Math.max(0, Math.min(FRAME_COUNTS.length - 1, activeRow | 0));
      const maxCols = FRAME_COUNTS[safeRow] || 1;
      const safeCol = Math.max(0, Math.min(maxCols - 1, activeFrame | 0));

      roamer.style.left = Math.round(roamerX) + 'px';
      roamer.style.top = Math.round(roamerY) + 'px';
      roamer.style.width = d.w + 'px';
      roamer.style.height = d.h + 'px';
      drawCrispSprite(roamCanvas, roamer, d.w, d.h, safeCol, safeRow, d.sheetW, d.sheetH);
      if (!roamer.classList.contains('is-entering') && !roamer.classList.contains('is-leaving') && !roamer.classList.contains('is-dragging')) {
        roamer.style.transform = activeJump !== 0 ? ('translateY(' + activeJump.toFixed(2) + 'px)') : '';
      } else if (roamer.classList.contains('is-dragging')) {
        roamer.style.transform = '';
      }

      if (roamBubble.classList.contains('is-show')) {
        positionRoamBubble(roamBubble.textContent);
      }
    }

    function renderFrame() {
      if (detached) {
        renderRoamerFrame();
        return;
      }
      const isCol = placement === 'collapsed';
      const isHero = !isCol && placement === 'hero-slot';
      const cellW = isCol ? COL_W : (isHero ? heroWidth : EXP_W);
      const cellH = isCol ? COL_H : (isHero ? heroHeight : EXP_H);
      const sheetW = isCol ? COL_SHEET_W : (isHero ? (heroWidth * SHEET_COLS) : EXP_SHEET_W);
      const sheetH = isCol ? COL_SHEET_H : (isHero ? (heroHeight * SHEET_ROWS) : EXP_SHEET_H);

      const safeRow = Math.max(0, Math.min(FRAME_COUNTS.length - 1, row | 0));
      const maxCols = FRAME_COUNTS[safeRow] || 1;
      const safeCol = Math.max(0, Math.min(maxCols - 1, frame | 0));

      sprite.style.width = cellW + 'px';
      sprite.style.height = cellH + 'px';
      drawCrispSprite(spriteCanvas, sprite, cellW, cellH, safeCol, safeRow, sheetW, sheetH);

      if (isCol) {
        actor.style.width = '';
        actor.style.height = '';
        actor.style.left = '';
        actor.style.transform = '';
      } else {
        actor.style.width = cellW + 'px';
        actor.style.height = cellH + 'px';
        if (placement === 'top-edge') {
          if (walkX === null) {
            walkX = clampWalkX(lastCardWidth - INIT_MARGIN_R, lastCardWidth);
          }
          actor.style.left = Math.round(walkX) + 'px';
        } else if (placement === 'hero-slot') {
          if (heroWalkX === null) {
            heroWalkX = clampHeroWalkX(null, heroInnerWidth, heroWidth);
          }
          actor.style.left = Math.round(heroWalkX) + 'px';
          // 气泡相对 actor 定位：用负 right 抵消走动偏移，使气泡右边缘始终贴齐槽位内容区右边界
          try {
            const overhang = (heroWalkX + heroWidth) - heroInnerWidth;
            stage.style.setProperty('--hero-bubble-right', Math.round(overhang) + 'px');
          } catch (e) { /* ignore */ }
        } else {
          actor.style.left = '0px';
        }
      }
    }

    function hideStageBubbleOnly() {
      if (bubbleTimer) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      bubbleUntil = 0;
      bubble.textContent = '';
      bubble.classList.remove('is-show');
      bubble.style.display = 'none';
    }

    function hideRoamBubble() {
      roamBubble.textContent = '';
      roamBubble.classList.remove('is-show');
      roamBubble.style.display = 'none';
      if (paradeActive || detached) {
        bubbleText = '';
      }
    }

    function positionRoamBubble(msg) {
      const vp = getViewportSize();
      const d = getRoamDim();
      const maxW = Math.min(240, Math.max(120, vp.vw - 16));
      const estW = Math.min(maxW, Math.max(96, String(msg || '').length * 12 + 24));
      const rawLeft = Math.round(roamerX + d.w / 2 - estW / 2);
      const clampedLeft = Math.max(8, Math.min(vp.vw - estW - 8, rawLeft));
      const relLeft = clampedLeft - Math.round(roamerX);

      roamBubble.style.maxWidth = maxW + 'px';
      roamBubble.style.left = relLeft + 'px';
      if (roamerY >= 56) {
        roamBubble.style.bottom = 'calc(100% + 6px)';
        roamBubble.style.top = 'auto';
      } else {
        roamBubble.style.bottom = 'auto';
        roamBubble.style.top = 'calc(100% + 6px)';
      }
    }

    function showRoamBubble(text, durationMs) {
      if (bubbleTimer) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      const msg = String(text || '').trim();
      if (!msg) {
        bubbleUntil = 0;
        hideRoamBubble();
        return;
      }
      bubbleText = msg;
      roamBubble.textContent = msg;
      roamBubble.classList.add('is-show');
      roamBubble.style.display = 'block';
      positionRoamBubble(msg);
      if (typeof durationMs === 'number' && isFinite(durationMs) && durationMs > 0) {
        bubbleUntil = Date.now() + durationMs;
        bubbleTimer = setTimeout(function () {
          bubbleTimer = null;
          bubbleUntil = 0;
          hideRoamBubble();
        }, durationMs);
      } else {
        bubbleUntil = 0;
      }
    }

    function hideBubble() {
      hideStageBubbleOnly();
      hideRoamBubble();
      if (celebrateTimer) {
        clearTimeout(celebrateTimer);
        celebrateTimer = null;
      }
      celebrating = false;
      bubbleText = '';
    }

    function showBubble(text, durationMs) {
      if (!enabled || destroyed) return;
      if (detached || paradeActive) {
        showRoamBubble(text, durationMs);
        return;
      }
      if (bubbleTimer) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      const msg = String(text || '').trim();
      if (!msg) {
        hideBubble();
        return;
      }
      bubbleText = msg;
      bubble.textContent = msg;
      bubble.classList.add('is-show');
      bubble.style.display = 'block';
      if (typeof durationMs === 'number' && isFinite(durationMs) && durationMs > 0) {
        bubbleUntil = Date.now() + durationMs;
        bubbleTimer = setTimeout(function () {
          bubbleTimer = null;
          hideBubble();
        }, durationMs);
      } else {
        bubbleUntil = 0;
      }
    }

    function returnToIdle() {
      mode = 'idle';
      row = 0;
      frame = 0;
      loopsLeft = -1;
      jumpTick = 0;
      jumpOffset = 0;
      thinkTick = 0;
      lookTick = 0;
      idleTicks = 0;
      manualWalkActive = false;
      heroWalkQueue = [];
      nextWalkTick = (placement === 'hero-slot')
        ? (HERO_WALK_MIN_TICKS + Math.floor(Math.random() * HERO_WALK_RAND_TICKS))
        : (20 + Math.floor(Math.random() * 16));
      autoRoamNextTick = DETACH_WALK_MIN_TICKS + Math.floor(Math.random() * DETACH_WALK_RAND_TICKS);
      actor.style.transform = '';
    }

    function startWave(loops) {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'wave';
      row = 3;
      frame = 0;
      loopsLeft = (typeof loops === 'number' && loops > 0) ? Math.round(loops) : 2;
      jumpTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
    }

    function startJump() {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'jump';
      row = 4;
      frame = 0;
      jumpTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
    }

    function startNod(loops) {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'nod';
      row = 5;
      frame = 0;
      loopsLeft = (typeof loops === 'number' && loops > 0) ? Math.round(loops) : 1;
      jumpTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
    }

    function startListen(loops) {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'listen';
      row = 6;
      frame = 0;
      loopsLeft = (typeof loops === 'number' && loops > 0) ? Math.round(loops) : 2;
      jumpTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
    }

    function startThink(resetTick, showManualBubble) {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'think';
      row = 7;
      frame = 0;
      if (resetTick !== false) thinkTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
      if (showManualBubble && !isRunning) {
        manualThinkBubble = thinkBag.next();
        showBubble(manualThinkBubble, MANUAL_THINK_TICKS * TICK_MS);
      }
    }

    function startSmile(loops) {
      manualWalkActive = false;
      heroWalkQueue = [];
      mode = 'smile';
      row = 8;
      frame = 0;
      loopsLeft = (typeof loops === 'number' && loops > 0) ? Math.round(loops) : 2;
      jumpTick = 0;
      jumpOffset = 0;
      lookTick = 0;
      idleTicks = 0;
      actor.style.transform = '';
      renderFrame();
    }

    function startWalk(isManual) {
      const manual = !!isManual;
      if (detached) {
        if ((!walkEnabled && !manual) || roamDragging || isRunning || celebrating || paradeActive) return false;
        const vp = getViewportSize();
        const d = getRoamDim();
        const minX = ROAM_EDGE_PAD;
        const maxX = Math.max(minX, vp.vw - d.w - ROAM_EDGE_PAD);
        if (maxX - minX < 36) return false;
        const span = Math.min(220, Math.max(64, (maxX - minX) * 0.45));
        const goRight = (roamerX <= minX + 40) ? true : ((roamerX >= maxX - 40) ? false : ((Math.random() >= 0.5)));
        let cand = roamerX + (goRight ? 1 : -1) * (60 + Math.random() * span);
        cand = Math.max(minX, Math.min(maxX, cand));
        if (Math.abs(cand - roamerX) < 42) {
          cand = (roamerX - minX > maxX - roamerX) ? minX : maxX;
        }
        autoRoamTargetX = Math.round(cand);
        if (Math.abs(autoRoamTargetX - roamerX) < DETACH_WALK_SPEED) return false;
        manualWalkActive = manual;
        mode = 'walk';
        row = autoRoamTargetX > roamerX ? 1 : 2;
        frame = 0;
        jumpOffset = 0;
        autoRoamWalkSeq++;
        if (autoRoamWalkSeq % 4 === 0 && !bubbleText && !isRunning && !celebrating && !letterOpen) {
          showRoamBubble(autoRoamBag.next(), 2000);
        }
        renderRoamerFrame();
        return true;
      }

      if (placement === 'hero-slot') {
        if ((!walkEnabled && !manual) || isRunning || celebrating || paradeActive) return false;
        if (!manual && (menuOpen || letterOpen)) return false;
        const pad = Math.min(HERO_WALK_PAD_X, Math.floor(Math.max(0, heroInnerWidth - heroWidth) / 2));
        const minX = pad;
        const maxX = Math.max(minX, heroInnerWidth - heroWidth - pad);
        if (maxX - minX < HERO_WALK_SPEED * 2) return false;
        const centerX = clampHeroWalkX(null, heroInnerWidth, heroWidth);
        if (heroWalkX === null) {
          heroWalkX = centerX;
        } else {
          heroWalkX = clampHeroWalkX(heroWalkX, heroInnerWidth, heroWidth);
        }
        const midX = (minX + maxX) / 2;
        const goLeftFirst = heroWalkX >= midX;
        const firstTarget = goLeftFirst ? minX : maxX;
        const secondTarget = goLeftFirst ? maxX : minX;
        if (manual) {
          if (Math.abs(firstTarget - heroWalkX) >= HERO_WALK_SPEED) {
            heroTargetX = firstTarget;
            heroWalkQueue = [secondTarget, centerX];
          } else {
            heroTargetX = secondTarget;
            heroWalkQueue = [firstTarget, centerX];
          }
        } else {
          heroTargetX = Math.abs(firstTarget - heroWalkX) >= 8 ? firstTarget : secondTarget;
          heroWalkQueue = [centerX];
        }
        if (Math.abs(heroTargetX - heroWalkX) < HERO_WALK_SPEED) return false;
        manualWalkActive = manual;
        mode = 'walk';
        row = heroTargetX > heroWalkX ? 1 : 2;
        frame = 0;
        jumpOffset = 0;
        actor.style.transform = '';
        renderFrame();
        return true;
      }

      if ((!walkEnabled && !manual) || placement !== 'top-edge') return false;
      const w = getCardWidth();
      const maxX = Math.max(WALK_MIN_X, w - WALK_MARGIN_R);
      if (maxX - WALK_MIN_X < 24) return false;
      if (walkX === null) walkX = clampWalkX(w - INIT_MARGIN_R, w);

      let cand = WALK_MIN_X + Math.random() * (maxX - WALK_MIN_X);
      if (Math.abs(cand - walkX) < 36) {
        cand = (walkX - WALK_MIN_X > maxX - walkX) ? WALK_MIN_X : maxX;
      }
      targetX = clampWalkX(cand, w);
      if (Math.abs(targetX - walkX) < WALK_SPEED) return false;

      manualWalkActive = manual;
      mode = 'walk';
      row = targetX > walkX ? 1 : 2;
      frame = 0;
      jumpOffset = 0;
      actor.style.transform = '';
      renderFrame();
      return true;
    }

    function getActorCenter() {
      if (detached) {
        const d = getRoamDim();
        return { x: roamerX + d.w / 2, y: roamerY + d.h / 2 };
      }
      const ar = typeof actor.getBoundingClientRect === 'function' ? actor.getBoundingClientRect() : null;
      if (ar && isFinite(ar.width) && ar.width > 0 && isFinite(ar.height) && ar.height > 0) {
        return {
          x: ar.left + ar.width / 2,
          y: ar.top + ar.height / 2
        };
      }
      const curH = placement === 'hero-slot' ? heroHeight : EXP_H;
      const curW = placement === 'hero-slot' ? heroWidth : EXP_W;
      if (placement === 'hero-slot' && petSlot && typeof petSlot.getBoundingClientRect === 'function') {
        const pr = petSlot.getBoundingClientRect();
        if (pr && isFinite(pr.width) && pr.width > 0 && isFinite(pr.height) && pr.height > 0) {
          return {
            x: pr.left + pr.width / 2,
            y: pr.bottom - curH / 2 - 2
          };
        }
      }
      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      if (hr) {
        if (placement === 'hero-slot') {
          const cardW = hr.width || DEFAULT_CARD_W;
          return {
            x: hr.left + cardW - 20 - 18 - curW / 2,
            y: hr.top + 58 + 38 + 24 + 18 + 16 + curH / 2
          };
        }
        const ax = placement === 'top-edge'
          ? (hr.left + (walkX !== null ? walkX : 0))
          : (placement === 'side-left' ? (hr.left - EXP_W - 2) : (placement === 'side-right' ? (hr.left + (hr.width || DEFAULT_CARD_W) + 2) : hr.left));
        const ay = placement === 'top-edge' ? (hr.top - EXP_H + 4) : (hr.top + 6);
        const w = placement === 'collapsed' ? COL_W : EXP_W;
        const h = placement === 'collapsed' ? COL_H : EXP_H;
        return { x: ax + w / 2, y: ay + h / 2 };
      }
      return null;
    }

    function applyLookDirection(limitDist) {
      if (!hasMouse) return false;
      const center = getActorCenter();
      if (!center) return false;
      const dx = mouseX - center.x;
      const dy = mouseY - center.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (limitDist) {
        if (dist < LOOK_MIN_DIST || dist > LOOK_MAX_DIST) return false;
      } else if (dist < 1) {
        row = 9;
        frame = 0;
        return true;
      }

      let deg = Math.atan2(dx, -dy) * 180 / Math.PI;
      if (deg < 0) deg += 360;
      const index = Math.round(deg / 22.5) % 16;
      if (index < 8) {
        row = 9;
        frame = index;
      } else {
        row = 10;
        frame = index - 8;
      }
      return true;
    }

    function startLook(ticks) {
      mode = 'look';
      lookTick = 0;
      lookLimitTicks = (typeof ticks === 'number' && ticks > 0) ? Math.round(ticks) : MANUAL_LOOK_TICKS;
      jumpTick = 0;
      jumpOffset = 0;
      idleTicks = 0;
      actor.style.transform = '';
      if (!applyLookDirection(false)) {
        row = 9;
        frame = 0;
      }
      renderFrame();
    }

    function updateLookAtCursor() {
      if (!applyLookDirection(true)) return false;
      renderFrame();
      return true;
    }

    function applyPerformFrame(t) {
      if (paradeStyle === 'celebrate') {
        if (t < 10) {
          roamRow = 4;
          roamFrame = t % FRAME_COUNTS[4];
          roamJumpOffset = -18 * Math.sin(Math.PI * (t % 4) / 4);
        } else {
          roamRow = 3;
          roamFrame = (t - 10) % FRAME_COUNTS[3];
          roamJumpOffset = 0;
        }
        return;
      }
      if (paradeStyle === 'shy') {
        if (t < 16) {
          roamRow = 5;
          roamFrame = t % FRAME_COUNTS[5];
          roamJumpOffset = 0;
        } else {
          roamRow = 4;
          roamFrame = (t - 16) % FRAME_COUNTS[4];
          roamJumpOffset = -14 * Math.sin(Math.PI * ((t - 16) % 4) / 4);
        }
        return;
      }
      // 默认 breeze：挥手接微笑
      if (t < 14) {
        roamRow = 3;
        roamFrame = t % FRAME_COUNTS[3];
        roamJumpOffset = 0;
      } else {
        roamRow = 8;
        roamFrame = (t - 14) % FRAME_COUNTS[8];
        roamJumpOffset = 0;
      }
    }

    function endParade(immediate) {
      const wasActive = paradeActive;
      paradeActive = false;
      paradePhase = 'idle';
      paradeLeaveTicks = 0;
      roamJumpOffset = 0;
      roamRow = 0;
      roamFrame = 0;
      clearRoamEnterTimer();
      setSnapTargetHighlight(false);
      roamer.classList.remove('is-active', 'is-entering', 'is-leaving', 'is-dragging');
      roamer.style.display = 'none';
      roamer.style.transform = '';
      hideRoamBubble();

      if (!detached) {
        stage.classList.remove('is-away');
        actor.style.opacity = '';
        actor.style.pointerEvents = '';
        awayTag.classList.remove('is-show', 'is-detached', 'is-parade');
        awayTag.style.display = 'none';
      }

      if (celebrateTimer) {
        clearTimeout(celebrateTimer);
        celebrateTimer = null;
      }
      celebrating = false;

      if (wasActive && !immediate) {
        bubbleText = '';
      } else if (immediate) {
        bubbleText = '';
      }

      if (isRunning && !immediate && enabled && !destroyed) {
        startThink(false, false);
        if (runningText) showBubble(runningText, 0);
      } else if (!detached) {
        returnToIdle();
        if (!destroyed) renderFrame();
      }
    }

    function beginWalkBack(showRecallMsg) {
      if (!paradeActive) return;
      paradePhase = 'walk-back';
      paradeLeaveTicks = 0;
      roamJumpOffset = 0;
      roamRow = (roamerStartX >= roamerX) ? 1 : 2;
      roamFrame = 0;
      if (showRecallMsg) {
        showRoamBubble('好的，我这就回去！');
      } else {
        hideRoamBubble();
      }
      renderRoamerFrame();
    }

    function computeDefaultDetachPos() {
      const vp = getViewportSize();
      const d = getRoamDim();
      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const ar = typeof actor.getBoundingClientRect === 'function' ? actor.getBoundingClientRect() : null;
      const panelLeft = (hr && isFinite(hr.left) && hr.width > 0) ? hr.left : (vp.vw - DEFAULT_CARD_W);
      const panelRight = (hr && isFinite(hr.right) && hr.width > 0) ? hr.right : vp.vw;
      const panelCenterX = (panelLeft + panelRight) / 2;
      const goLeft = panelCenterX >= vp.vw / 2;
      const rawX = goLeft ? (panelLeft - d.w - 36) : (panelRight + 36);
      const rawY = (ar && isFinite(ar.height) && ar.height > 0)
        ? (ar.top - Math.round((d.h - EXP_H) / 2))
        : (((hr && isFinite(hr.top)) ? hr.top : 140) + 120);
      return clampRoamPos(rawX, rawY, d);
    }

    function detachToPage(pos) {
      if (destroyed || !enabled || !hostVisible) return false;
      if (card.classList && card.classList.contains('collapsed')) return false;

      const p = pos && typeof pos === 'object' ? pos : {};
      const d = getRoamDim();
      let targetPos;
      if (isFinite(p.x) && isFinite(p.y)) {
        targetPos = clampRoamPos(Number(p.x), Number(p.y), d);
      } else if (isFinite(p.left) && isFinite(p.top)) {
        targetPos = clampRoamPos(Number(p.left), Number(p.top), d);
      } else if (isFinite(p.clientX) && isFinite(p.clientY)) {
        targetPos = clampRoamPos(Number(p.clientX) - d.w / 2, Number(p.clientY) - d.h / 2, d);
      } else {
        targetPos = computeDefaultDetachPos();
      }

      if (paradeActive) {
        paradeActive = false;
        paradePhase = 'idle';
        paradeLeaveTicks = 0;
        roamJumpOffset = 0;
      }

      hideStageBubbleOnly();
      detached = true;
      roamerX = targetPos.x;
      roamerY = targetPos.y;
      returnToIdle();
      autoRoamNextTick = 16;

      updateAwayTagDisplay();
      updateRoamerAria();
      stage.classList.add('is-away');
      actor.style.opacity = '0';
      actor.style.pointerEvents = 'none';
      awayTag.classList.add('is-show');
      awayTag.style.display = 'flex';

      roamer.classList.add('is-active');
      roamer.style.display = 'block';
      if (!p.dragging) {
        triggerRoamerEnterTransition();
      } else {
        clearRoamEnterTimer();
        roamer.classList.remove('is-entering', 'is-leaving');
      }
      renderRoamerFrame();

      if (p.phrase) {
        showRoamBubble(p.phrase, p.durationMs || 2200);
      } else if (!p.silent) {
        startWave(1);
        showRoamBubble(dragStartBag.next(), 2200);
      }

      if (letterOpen) {
        positionLetterCard();
      }
      return true;
    }

    function attachToPanel(attachOpts) {
      if (!detached && !paradeActive) return false;
      const ao = attachOpts && typeof attachOpts === 'object' ? attachOpts : {};
      const wasDetached = detached;
      detached = false;
      roamDragging = false;
      roamPressActive = false;
      roamDragMoved = false;
      resetDragWalkState(false);
      setSnapTargetHighlight(false);
      clearRoamLongPressTimer();
      detachRoamPressListeners();

      if (paradeActive) {
        endParade(true);
      } else {
        clearRoamEnterTimer();
        roamer.classList.remove('is-active', 'is-entering', 'is-leaving', 'is-dragging');
        roamer.style.display = 'none';
        roamer.style.transform = '';
        hideRoamBubble();
        stage.classList.remove('is-away');
        actor.style.opacity = '';
        actor.style.pointerEvents = '';
        awayTag.classList.remove('is-show', 'is-detached', 'is-parade');
        awayTag.style.display = 'none';
      }

      updateAwayTagDisplay();
      updateRoamerAria();

      if (isRunning && enabled && !destroyed) {
        startThink(false, false);
        if (runningText) showBubble(runningText, 0);
      } else if (!ao.silent && enabled && !destroyed && hostVisible && !(card.classList && card.classList.contains('collapsed'))) {
        startWave(1);
        const msg = ao.message !== undefined ? String(ao.message) : (wasDetached ? attachBag.next() : '我回来啦！');
        if (msg) showBubble(msg, 1800);
      } else {
        returnToIdle();
        if (!destroyed) renderFrame();
      }
      return true;
    }

    function startParade(paradeOpts) {
      if (destroyed || !enabled || !hostVisible) return false;
      if (card.classList && card.classList.contains('collapsed')) return false;

      const po = paradeOpts && typeof paradeOpts === 'object' ? paradeOpts : {};
      const nextStyle = po.style === 'celebrate' || po.style === 'shy' ? po.style : 'breeze';
      const nextTheme = po.theme || (nextStyle === 'shy' ? 'pink' : 'violet');
      const nextText = po.text !== undefined ? String(po.text || '').trim() : breezeBag.next();
      const nextPerformTicks = nextStyle === 'celebrate' ? ROAM_CELEBRATE_TICKS : ROAM_PERFORM_TICKS;
      const nextBurst = typeof po.particleCount === 'number' && isFinite(po.particleCount) ? Math.max(0, Math.round(po.particleCount)) : 8;

      // 自由悬浮态下不硬拉回面板，直接在当前位置原地高光演出 + 撒花瓣
      if (detached) {
        if (nextStyle === 'celebrate') {
          startJump();
        } else if (nextStyle === 'shy') {
          startNod(1);
        } else {
          startWave(2);
        }
        if (nextBurst > 0) {
          spawnRoamerParticles(nextTheme, nextBurst);
        }
        if (nextText) {
          showRoamBubble(nextText, nextStyle === 'celebrate' ? 3600 : 2600);
        }
        if (letterOpen) positionLetterCard();
        return true;
      }

      paradeStyle = nextStyle;
      paradeTheme = nextTheme;
      paradeText = nextText;
      paradePerformTotal = nextPerformTicks;
      paradeBurstCount = nextBurst;
      paradePerformTick = 0;
      paradeWalkTick = 0;
      paradeLeaveTicks = 0;

      if (paradeActive) {
        // 已在外出中：平滑更新本次动作与气泡
        roamer.classList.remove('is-leaving');
        if (paradePhase === 'walk-back') {
          paradePhase = 'walk-out';
          roamRow = (roamerTargetX >= roamerX) ? 1 : 2;
          roamFrame = 0;
        } else if (paradePhase === 'perform') {
          applyPerformFrame(0);
          spawnRoamerParticles(paradeTheme, paradeBurstCount);
        }
        if (paradeText) showRoamBubble(paradeText);
        renderRoamerFrame();
        return true;
      }

      paradeSeq++;
      const vp = getViewportSize();
      const d = getRoamDim();
      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const ar = typeof actor.getBoundingClientRect === 'function' ? actor.getBoundingClientRect() : null;

      const panelLeft = (hr && isFinite(hr.left) && hr.width > 0) ? hr.left : (vp.vw - DEFAULT_CARD_W);
      const panelRight = (hr && isFinite(hr.right) && hr.width > 0) ? hr.right : vp.vw;
      const panelCenterX = (panelLeft + panelRight) / 2;
      const goLeft = panelCenterX >= vp.vw / 2;

      const dist = (typeof po.distance === 'number' && isFinite(po.distance))
        ? Math.max(130, Math.min(210, Math.round(po.distance)))
        : (150 + (paradeSeq % 3) * 20);

      if (goLeft) {
        roamerStartX = Math.round(Math.max(12, Math.min(vp.vw - d.w - 12, panelLeft - 32)));
        roamerTargetX = Math.round(Math.max(12, roamerStartX - dist));
      } else {
        roamerStartX = Math.round(Math.max(12, Math.min(vp.vw - d.w - 12, panelRight - d.w + 32)));
        roamerTargetX = Math.round(Math.min(vp.vw - d.w - 12, roamerStartX + dist));
      }

      const rawY = (ar && isFinite(ar.height) && ar.height > 0)
        ? (ar.top - Math.round((d.h - EXP_H) / 2))
        : (((hr && isFinite(hr.top)) ? hr.top : 140) + 120);
      const maxY = Math.max(ROAM_Y_MIN, vp.vh - Math.max(ROAM_Y_BOTTOM_PAD, d.h + 16));
      roamerY = Math.round(Math.max(ROAM_Y_MIN, Math.min(maxY, rawY)));
      roamerX = roamerStartX;

      hideStageBubbleOnly();
      paradeActive = true;
      paradePhase = 'walk-out';
      roamRow = (roamerTargetX >= roamerX) ? 1 : 2;
      roamFrame = 0;
      roamJumpOffset = 0;

      updateAwayTagDisplay();
      updateRoamerAria();
      stage.classList.add('is-away');
      actor.style.opacity = '0';
      actor.style.pointerEvents = 'none';
      awayTag.classList.add('is-show');
      awayTag.style.display = 'flex';

      roamer.classList.add('is-active');
      roamer.style.display = 'block';
      triggerRoamerEnterTransition();
      if (paradeText) {
        showRoamBubble(paradeText);
      } else {
        hideRoamBubble();
      }
      renderRoamerFrame();
      return true;
    }

    function recallFromParade(recallOpts) {
      if (detached) {
        const ro = recallOpts && typeof recallOpts === 'object' ? recallOpts : {};
        return attachToPanel({ silent: !!ro.silent, message: ro.message || '我回来啦！' });
      }
      if (!paradeActive) return false;
      const ro = recallOpts && typeof recallOpts === 'object' ? recallOpts : {};
      if (ro.walkBack) {
        if (paradePhase !== 'walk-back') {
          beginWalkBack(true);
        }
        return true;
      }
      endParade(true);
      if (!ro.silent && enabled && !destroyed && hostVisible) {
        startWave(1);
        showBubble('我回来啦！', 1600);
      }
      return true;
    }

    function tickParade() {
      if (!paradeActive) return;

      if (paradePhase === 'walk-out') {
        const delta = roamerTargetX - roamerX;
        if (Math.abs(delta) <= ROAM_SPEED) {
          roamerX = roamerTargetX;
          paradePhase = 'perform';
          paradePerformTick = 0;
          roamJumpOffset = 0;
          applyPerformFrame(0);
          if (paradeBurstCount > 0) {
            spawnRoamerParticles(paradeTheme, paradeBurstCount);
          }
        } else {
          roamerX += (delta > 0 ? ROAM_SPEED : -ROAM_SPEED);
          roamRow = delta > 0 ? 1 : 2;
          roamFrame = (roamFrame + 1) % FRAME_COUNTS[roamRow];
          paradeWalkTick++;
          if (paradeWalkTick % 3 === 1) {
            spawnRoamerParticles(paradeTheme, 2);
          }
        }
        renderRoamerFrame();
        return;
      }

      if (paradePhase === 'perform') {
        paradePerformTick++;
        if (paradePerformTick >= paradePerformTotal) {
          beginWalkBack(false);
          return;
        }
        applyPerformFrame(paradePerformTick);
        renderRoamerFrame();
        return;
      }

      if (paradePhase === 'walk-back') {
        if (paradeLeaveTicks > 0) {
          paradeLeaveTicks++;
          if (paradeLeaveTicks > ROAM_LEAVE_FADE_TICKS) {
            endParade(false);
          }
          return;
        }
        const delta = roamerStartX - roamerX;
        if (Math.abs(delta) <= ROAM_SPEED) {
          roamerX = roamerStartX;
          if (isReducedMotion()) {
            endParade(false);
            return;
          }
          roamRow = 0;
          roamFrame = 0;
          paradeLeaveTicks = 1;
          roamer.classList.add('is-leaving');
          renderRoamerFrame();
          return;
        }
        roamerX += (delta > 0 ? ROAM_SPEED : -ROAM_SPEED);
        roamRow = delta > 0 ? 1 : 2;
        roamFrame = (roamFrame + 1) % FRAME_COUNTS[roamRow];
        renderRoamerFrame();
      }
    }

    function setRoamScaleIndex(nextIdx, scaleOpts) {
      const so = scaleOpts && typeof scaleOpts === 'object' ? scaleOpts : {};
      const clampedIdx = Math.max(0, Math.min(ROAM_SCALES.length - 1, Math.round(Number(nextIdx))));
      const prevDim = getRoamDim();
      const hitEdge = (so.delta && clampedIdx === roamScaleIndex);

      roamScaleIndex = clampedIdx;
      const nextDim = getRoamDim();
      if (so.persist !== false) {
        safeStorageSet(STORE_SCALE, String(roamScaleIndex));
      }

      // 以底边中心为锚点平稳缩放并钳制视口
      if (paradeActive || detached) {
        const anchorX = roamerX + prevDim.w / 2;
        const anchorY = roamerY + prevDim.h;
        const clamped = clampRoamPos(anchorX - nextDim.w / 2, anchorY - nextDim.h, nextDim);
        roamerX = clamped.x;
        roamerY = clamped.y;
        renderRoamerFrame();
        if (letterOpen) positionLetterCard();
      } else {
        roamer.style.width = nextDim.w + 'px';
        roamer.style.height = nextDim.h + 'px';
        roamer.style.backgroundSize = nextDim.sheetW + 'px ' + nextDim.sheetH + 'px';
      }

      if (!so.silent && enabled && !destroyed && hostVisible) {
        let tip;
        if (so.isReset) {
          tip = '已还原默认大小';
        } else if (hitEdge) {
          tip = (so.delta > 0 ? '已是最大大小 ' : '已是最小大小 ') + nextDim.label;
        } else {
          tip = '大小 ' + nextDim.label;
        }
        showBubble(tip, 1200);
      }

      return roamScaleIndex;
    }

    function stepRoamScale(delta, scaleOpts) {
      const d = Number(delta);
      const step = d > 0 ? 1 : (d < 0 ? -1 : 0);
      if (step === 0) return roamScaleIndex;
      const so = scaleOpts && typeof scaleOpts === 'object' ? Object.assign({}, scaleOpts) : {};
      so.delta = step;
      return setRoamScaleIndex(roamScaleIndex + step, so);
    }

    function resetRoamScale(scaleOpts) {
      const so = scaleOpts && typeof scaleOpts === 'object' ? Object.assign({}, scaleOpts) : {};
      so.isReset = true;
      return setRoamScaleIndex(DEFAULT_ROAM_SCALE_INDEX, so);
    }

    function rectOverlapArea(a, b) {
      if (!a || !b) return 0;
      const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return ox * oy;
    }

    function positionLetterCard() {
      const vp = getViewportSize();
      const cardW = Math.min(316, Math.max(220, vp.vw - 24));
      const estH = 216;
      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const minX = 12;
      const maxX = Math.max(minX, vp.vw - cardW - 12);
      const minY = 16;
      const maxY = Math.max(minY, vp.vh - estH - 16);

      const obstacles = [];
      if (paradeActive || detached) {
        const d = getRoamDim();
        const pad = 16;
        if (paradeActive && !detached) {
          const rxMin = Math.min(roamerX, roamerTargetX);
          const rxMax = Math.max(roamerX, roamerTargetX) + d.w;
          obstacles.push({
            box: {
              left: rxMin - pad,
              top: roamerY - pad,
              right: rxMax + pad,
              bottom: roamerY + d.h + pad
            },
            weight: 100
          });
        } else {
          obstacles.push({
            box: {
              left: roamerX - pad,
              top: roamerY - pad,
              right: roamerX + d.w + pad,
              bottom: roamerY + d.h + pad
            },
            weight: 100
          });
        }
      }
      if (hostVisible && hr && isFinite(hr.left) && hr.width > 0 && hr.height > 0) {
        obstacles.push({
          box: {
            left: hr.left - 10,
            top: hr.top - 10,
            right: hr.right + 10,
            bottom: hr.bottom + 10
          },
          weight: 10
        });
      }

      const candidates = [];
      function pushCand(x, y) {
        candidates.push({
          left: Math.round(Math.max(minX, Math.min(maxX, x))),
          top: Math.round(Math.max(minY, Math.min(maxY, y)))
        });
      }

      if (hr && isFinite(hr.left) && hr.width > 0) {
        const baseTop = hr.top + 24;
        if (hr.left >= cardW + 24) pushCand(hr.left - cardW - 16, baseTop);
        if (vp.vw - hr.right >= cardW + 24) pushCand(hr.right + 16, baseTop);
        pushCand(hr.left - cardW - 16, baseTop);
        pushCand(hr.right + 16, baseTop);
        pushCand(hr.left, baseTop);
      }

      if (paradeActive || detached) {
        const d = getRoamDim();
        pushCand(roamerX - cardW - 20, roamerY);
        pushCand(roamerX + d.w + 20, roamerY);
        pushCand(roamerX, roamerY - estH - 18);
        pushCand(roamerX, roamerY + d.h + 18);
      }

      pushCand(24, 28);
      pushCand(24, maxY);
      pushCand(maxX, 28);
      pushCand(maxX, maxY);
      pushCand((vp.vw - cardW) / 2, 28);
      pushCand((vp.vw - cardW) / 2, maxY);

      let best = candidates[0] || { left: minX, top: minY };
      let bestCost = Infinity;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const cBox = { left: c.left, top: c.top, right: c.left + cardW, bottom: c.top + estH };
        let cost = i * 0.01;
        for (let j = 0; j < obstacles.length; j++) {
          cost += rectOverlapArea(cBox, obstacles[j].box) * obstacles[j].weight;
        }
        if (cost < bestCost) {
          bestCost = cost;
          best = c;
          if (cost < 1) break;
        }
      }

      letterCard.style.width = cardW + 'px';
      letterCard.style.left = Math.round(best.left) + 'px';
      letterCard.style.top = Math.round(best.top) + 'px';
      letterCard.style.right = 'auto';
    }

    function closeLetter() {
      if (!letterOpen) return;
      letterOpen = false;
      letterCard.classList.remove('is-open');
      letterCard.style.display = 'none';
    }

    function renderLetterByIndex(idx) {
      const safeIdx = ((Math.floor(idx) % LETTERS.length) + LETTERS.length) % LETTERS.length;
      if (collectedLetters.indexOf(safeIdx) < 0) {
        collectedLetters.push(safeIdx);
      }
      safeStorageSet(STORE_LETTERS, JSON.stringify(collectedLetters));
      currentLetterIdx = safeIdx;

      const item = LETTERS[safeIdx];
      const themeTag = getLetterThemeTag(safeIdx);
      letterTitle.textContent = item.title;
      letterTag.textContent = themeTag;
      letterBody.textContent = item.body;
      letterProgress.textContent = '信笺 ' + collectedLetters.length + '/' + LETTERS.length;
      letterOpen = true;
      letterCard.classList.add('is-open');
      letterCard.style.display = 'flex';
      positionLetterCard();

      return {
        index: safeIdx,
        title: item.title,
        tag: themeTag,
        body: item.body,
        collected: collectedLetters.length,
        total: LETTERS.length
      };
    }

    function openLetter(forceIdx, letterOpts) {
      if (!enabled || destroyed) return null;
      const lo = letterOpts && typeof letterOpts === 'object' ? letterOpts : {};
      const stored = readCollectedLettersFromStorage();
      if (safeStorageGet(STORE_LETTERS) === null && collectedLetters.length > 0) {
        collectedLetters = [];
      } else if (stored.length > 0 && collectedLetters.length === 0) {
        collectedLetters = stored;
      }

      let idx = -1;
      if (typeof forceIdx === 'number' && isFinite(forceIdx)) {
        const rawIdx = Math.floor(forceIdx);
        idx = ((rawIdx % LETTERS.length) + LETTERS.length) % LETTERS.length;
      } else {
        for (let i = 0; i < LETTERS.length; i++) {
          if (collectedLetters.indexOf(i) < 0) {
            idx = i;
            break;
          }
        }
        if (idx < 0) {
          idx = letterCycleIdx % LETTERS.length;
          letterCycleIdx = (letterCycleIdx + 1) % LETTERS.length;
        }
      }

      const res = renderLetterByIndex(idx);
      lastEasterEgg = 'letter';

      if (!lo.quiet) {
        if (detached) {
          spawnRoamerParticles('gold', 10);
          startWave(2);
          showRoamBubble('这是为您写下的信笺。', 2600);
          positionLetterCard();
        } else {
          spawnActorParticles('gold', 10);
          if (!startParade({ style: 'celebrate', theme: 'gold', text: '这是为您写下的信笺。', particleCount: 10 })) {
            startWave(2);
            showBubble('这是为您写下的信笺。', 2600);
          } else {
            positionLetterCard();
          }
        }
      }

      return res;
    }

    function flipPrevLetter() {
      if (!enabled || destroyed) return null;
      const prevIdx = (currentLetterIdx - 1 + LETTERS.length) % LETTERS.length;
      const res = renderLetterByIndex(prevIdx);
      lastEasterEgg = 'letter';
      if (detached) {
        startSmile(1);
        spawnRoamerParticles('gold', 6);
      } else if (!paradeActive) {
        startSmile(1);
        spawnActorParticles('gold', 6);
      }
      positionLetterCard();
      return res;
    }

    function flipNextLetter() {
      if (!enabled || destroyed) return null;
      const nextIdx = (currentLetterIdx + 1) % LETTERS.length;
      const res = renderLetterByIndex(nextIdx);
      lastEasterEgg = 'letter';
      if (detached) {
        startSmile(1);
        spawnRoamerParticles('gold', 6);
      } else if (!paradeActive) {
        startSmile(1);
        spawnActorParticles('gold', 6);
      }
      positionLetterCard();
      return res;
    }

    function onTick() {
      if (destroyed || !enabled || !hostVisible) return;
      if (doc.visibilityState === 'hidden') return;

      if (bubbleUntil > 0 && Date.now() >= bubbleUntil) {
        hideBubble();
      }

      // 宿主卡片打开全高二级页时舞台被隐藏，暂停空转计算与重绘并收起右键菜单
      const isSubpageOpen = !!(card && card.classList && card.classList.contains('is-subpage-open'));
      if (isSubpageOpen && menuOpen) {
        closeMenu();
      }
      if (!detached && !paradeActive && isSubpageOpen) {
        return;
      }

      if (paradeActive && !detached) {
        tickParade();
        return;
      }

      if (mode === 'jump') {
        jumpTick++;
        const phase = jumpTick % 4;
        const amp = detached ? -14 : -10;
        jumpOffset = (!detached && placement === 'collapsed') ? 0 : (amp * Math.sin(Math.PI * phase / 4));
        if (!detached) {
          actor.style.transform = jumpOffset !== 0 ? ('translateY(' + jumpOffset.toFixed(2) + 'px)') : '';
        }
        frame = (frame + 1) % FRAME_COUNTS[4];
        if (jumpTick >= 8) {
          jumpOffset = 0;
          actor.style.transform = '';
          if (isRunning) {
            startThink(false, false);
          } else {
            returnToIdle();
          }
        }
        renderFrame();
        return;
      }

      if (mode === 'think') {
        thinkTick++;
        frame = (frame + 1) % FRAME_COUNTS[7];
        if (!isRunning && thinkTick >= MANUAL_THINK_TICKS) {
          if (manualThinkBubble && bubbleText === manualThinkBubble) {
            manualThinkBubble = '';
            hideBubble();
          }
          returnToIdle();
        }
        renderFrame();
        return;
      }

      if (mode === 'look') {
        lookTick++;
        applyLookDirection(false);
        if (lookTick >= lookLimitTicks) {
          if (isRunning) {
            startThink(false, false);
          } else {
            returnToIdle();
          }
        }
        renderFrame();
        return;
      }

      if (mode === 'walk') {
        if (detached) {
          if ((!walkEnabled && !manualWalkActive) || roamDragging || menuOpen || paradeActive || isRunning || celebrating) {
            returnToIdle();
            renderFrame();
            return;
          }
          const vp = getViewportSize();
          const d = getRoamDim();
          const minX = ROAM_EDGE_PAD;
          const maxX = Math.max(minX, vp.vw - d.w - ROAM_EDGE_PAD);
          const delta = autoRoamTargetX - roamerX;
          if (Math.abs(delta) <= DETACH_WALK_SPEED) {
            roamerX = Math.round(Math.max(minX, Math.min(maxX, autoRoamTargetX)));
            returnToIdle();
            renderFrame();
            return;
          }
          const nextX = roamerX + (delta > 0 ? DETACH_WALK_SPEED : -DETACH_WALK_SPEED);
          roamerX = Math.round(Math.max(minX, Math.min(maxX, nextX)));
          if ((delta < 0 && roamerX <= minX) || (delta > 0 && roamerX >= maxX)) {
            returnToIdle();
            renderFrame();
            return;
          }
          row = delta > 0 ? 1 : 2;
          frame = (frame + 1) % FRAME_COUNTS[row];
          renderFrame();
          return;
        }

        if (placement === 'hero-slot') {
          if ((!walkEnabled && !manualWalkActive) || menuOpen || paradeActive || isRunning || celebrating) {
            returnToIdle();
            renderFrame();
            return;
          }
          heroWalkX = clampHeroWalkX(heroWalkX, heroInnerWidth, heroWidth);
          heroTargetX = clampHeroWalkX(heroTargetX, heroInnerWidth, heroWidth);
          let delta = heroTargetX - heroWalkX;
          if (delta === 0 && heroWalkQueue.length > 0) {
            heroTargetX = clampHeroWalkX(heroWalkQueue.shift(), heroInnerWidth, heroWidth);
            delta = heroTargetX - heroWalkX;
          }
          if (delta === 0) {
            returnToIdle();
            renderFrame();
            return;
          }
          const stepDir = delta > 0 ? 1 : -1;
          if (Math.abs(delta) <= HERO_WALK_SPEED) {
            heroWalkX = heroTargetX;
            if (heroWalkQueue.length === 0) {
              returnToIdle();
              renderFrame();
              return;
            }
          } else {
            heroWalkX = clampHeroWalkX(heroWalkX + stepDir * HERO_WALK_SPEED, heroInnerWidth, heroWidth);
          }
          row = stepDir > 0 ? 1 : 2;
          frame = (frame + 1) % FRAME_COUNTS[row];
          renderFrame();
          return;
        }

        if ((!walkEnabled && !manualWalkActive) || placement !== 'top-edge') {
          returnToIdle();
          renderFrame();
          return;
        }
        const w = getCardWidth();
        const maxX = Math.max(WALK_MIN_X, w - WALK_MARGIN_R);
        const delta = targetX - walkX;
        if (Math.abs(delta) <= WALK_SPEED) {
          walkX = clampWalkX(targetX, w);
          returnToIdle();
          renderFrame();
          return;
        }
        const nextX = walkX + (delta > 0 ? WALK_SPEED : -WALK_SPEED);
        walkX = clampWalkX(nextX, w);
        if ((delta < 0 && walkX <= WALK_MIN_X) || (delta > 0 && walkX >= maxX)) {
          returnToIdle();
          renderFrame();
          return;
        }
        row = delta > 0 ? 1 : 2;
        frame = (frame + 1) % FRAME_COUNTS[row];
        renderFrame();
        return;
      }

      if (mode === 'wave' || mode === 'nod' || mode === 'listen' || mode === 'smile' || mode === 'action') {
        frame++;
        if (frame >= FRAME_COUNTS[row]) {
          frame = 0;
          loopsLeft--;
          if (loopsLeft <= 0) {
            if (isRunning) {
              startThink(false, false);
            } else {
              returnToIdle();
            }
          }
        }
        renderFrame();
        return;
      }

      // 拖拽悬浮移动中：刚移动过时按自然步频推进当前行走方向行，按住停顿超 ~200ms 自动切回正面待机帧
      const activeDragging = !!(detached && (roamDragging || pressMode === 'roam-drag'));
      if (activeDragging) {
        idleTicks = 0;
        const now = Date.now();
        if (dragLastMoveAt > 0 && (now - dragLastMoveAt) < DRAG_PAUSE_MS) {
          if (row !== 1 && row !== 2) {
            row = dragWalkRow === 2 ? 2 : 1;
          }
          if (dragStepDist >= DRAG_WALK_STEP_PX && (dragLastFrameAt === 0 || (now - dragLastFrameAt) >= DRAG_WALK_FRAME_MS)) {
            frame = (frame + 1) % FRAME_COUNTS[row];
            dragLastFrameAt = now;
            dragStepDist = 0;
          }
          renderFrame();
          return;
        }
        if (row !== 0 || frame !== 0) {
          row = 0;
          frame = 0;
          dragStepDist = 0;
          dragLastFrameAt = 0;
        }
        renderFrame();
        return;
      }

      // idle 待机模式
      if (updateLookAtCursor()) {
        idleTicks = 0;
        return;
      }

      if (!isRunning && !menuOpen && !roamDragging && !paradeActive && !celebrating && doc.visibilityState !== 'hidden') {
        idleTicks++;
        if (walkEnabled && !letterOpen) {
          if (detached) {
            if (idleTicks >= autoRoamNextTick) {
              if (startWalk(false)) return;
              idleTicks = 0;
              autoRoamNextTick = DETACH_WALK_MIN_TICKS + Math.floor(Math.random() * DETACH_WALK_RAND_TICKS);
            }
          } else if (placement === 'hero-slot') {
            if (idleTicks >= nextWalkTick) {
              if (startWalk(false)) return;
              idleTicks = 0;
              nextWalkTick = HERO_WALK_MIN_TICKS + Math.floor(Math.random() * HERO_WALK_RAND_TICKS);
            }
          } else if (placement === 'top-edge') {
            if (idleTicks >= nextWalkTick) {
              if (startWalk(false)) return;
              idleTicks = 0;
              nextWalkTick = 20 + Math.floor(Math.random() * 16);
            }
          }
        }
        // 空闲自然微动作：待机满 ~100 ticks（~11s）轻做一次点头或聆听后平滑回待机
        if (idleTicks >= IDLE_MICRO_TICKS) {
          idleMicroToggle = !idleMicroToggle;
          if (idleMicroToggle) startNod(1);
          else startListen(1);
          return;
        }
      }

      if (row !== 0) {
        row = 0;
        frame = 0;
      } else {
        frame = (frame + 1) % FRAME_COUNTS[0];
      }
      renderFrame();
    }

    function startTimer() {
      if (destroyed || !enabled || !hostVisible || timerId !== null) return;
      timerId = setInterval(onTick, TICK_MS);
    }

    function stopTimer() {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    function syncMenuItemsState() {
      itemAutoRoam.classList.toggle('is-checked', !!walkEnabled);
      itemAutoRoam.setAttribute('aria-checked', walkEnabled ? 'true' : 'false');

      const detachLabelEl = itemDetach.querySelector('.uh-violet-menu-label');
      if (detached) {
        itemDetach.dataset.action = 'attach';
        if (detachLabelEl) detachLabelEl.textContent = '回到面板';
        else itemDetach.textContent = '回到面板';
      } else {
        itemDetach.dataset.action = 'detach';
        if (detachLabelEl) detachLabelEl.textContent = '出来透透气';
        else itemDetach.textContent = '出来透透气';
      }
    }

    function closeMenu() {
      if (!menuOpen) return;
      menuOpen = false;
      menu.classList.remove('is-open');
      menu.style.display = 'none';
    }

    function clampMenuToViewport(rawX, rawY) {
      const mr = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect() : null;
      const menuW = (mr && mr.width > 0) ? mr.width : 156;
      const menuH = (mr && mr.height > 0) ? mr.height : 368;
      const parsedX = parseFloat(menu.style.left);
      const parsedY = parseFloat(menu.style.top);
      const targetX = (typeof rawX === 'number' && isFinite(rawX)) ? rawX : (isFinite(parsedX) ? parsedX : 8);
      const targetY = (typeof rawY === 'number' && isFinite(rawY)) ? rawY : (isFinite(parsedY) ? parsedY : 8);

      const vp = getViewportSize();
      const maxX = Math.max(8, vp.vw - menuW - 8);
      const maxY = Math.max(8, vp.vh - menuH - 8);

      menu.style.left = Math.round(Math.max(8, Math.min(maxX, targetX))) + 'px';
      menu.style.top = Math.round(Math.max(8, Math.min(maxY, targetY))) + 'px';
    }

    function openMenu(clientX, clientY, anchorEl) {
      if (!enabled || destroyed) return;
      if (mode === 'walk') {
        returnToIdle();
        renderFrame();
      }
      syncMenuItemsState();
      menuOpen = true;
      menu.classList.add('is-open');
      menu.style.display = 'flex';

      let rawX = isFinite(clientX) ? Number(clientX) : 0;
      let rawY = isFinite(clientY) ? Number(clientY) : 0;
      if (rawX <= 0 && rawY <= 0) {
        const refEl = anchorEl || (detached ? roamer : actor);
        const ar = typeof refEl.getBoundingClientRect === 'function' ? refEl.getBoundingClientRect() : null;
        if (ar && ar.width > 0) {
          rawX = ar.left;
          rawY = ar.bottom + 4;
        } else if (detached) {
          const d = getRoamDim();
          rawX = roamerX;
          rawY = roamerY + d.h + 4;
        }
      }

      clampMenuToViewport(rawX, rawY);
    }

    function syncLayout() {
      if (destroyed) return;
      if (!enabled) {
        detached = false;
        setSnapTargetHighlight(false);
        endParade(true);
        clearAllParticles();
        closeLetter();
        clearPetSlotInlineSizing();
        if (petSlot) petSlot.classList.add('is-empty');
        card.classList.remove('uh-violet-collapsed');
        stage.classList.remove('is-hero-slot', 'is-collapsed', 'is-docked-right', 'is-top-edge', 'is-side-left', 'is-side-right', 'is-bubble-side');
        stage.style.display = 'none';
        return;
      }

      stage.style.display = '';
      if (menuOpen && card && card.classList && card.classList.contains('is-subpage-open')) {
        closeMenu();
      }
      const isCollapsed = !!(card.classList && card.classList.contains('collapsed'));
      const isDockedRight = !!(card.classList && card.classList.contains('docked-right'));

      if (isCollapsed) {
        if (detached || roamDragging || pressMode === 'roam-drag') {
          resetAllDragState();
        }
        if (detached) {
          detached = false;
          roamer.classList.remove('is-active', 'is-entering', 'is-leaving', 'is-dragging');
          roamer.style.display = 'none';
          hideRoamBubble();
          stage.classList.remove('is-away');
          actor.style.opacity = '';
          actor.style.pointerEvents = '';
          awayTag.classList.remove('is-show', 'is-detached', 'is-parade');
          awayTag.style.display = 'none';
        }
        if (paradeActive) {
          endParade(true);
        }
        clearAllParticles();
        closeLetter();
        clearPetSlotInlineSizing();
        placement = 'collapsed';
        if (petSlot) petSlot.classList.add('is-empty');
        mountStageInto(shadow);
        card.classList.add('uh-violet-collapsed');
        stage.classList.add('is-collapsed');
        stage.classList.toggle('is-docked-right', isDockedRight);
        stage.classList.remove('is-hero-slot', 'is-top-edge', 'is-side-left', 'is-side-right', 'is-bubble-side');
        actor.title = '点击展开练一练助手，按住可拖动';
        actor.setAttribute('aria-label', '点击展开练一练助手，按住可拖动');
        if (mode === 'walk') {
          returnToIdle();
        } else if (jumpOffset !== 0) {
          jumpOffset = 0;
          actor.style.transform = '';
        }
        renderFrame();
        return;
      }

      card.classList.remove('uh-violet-collapsed');
      stage.classList.remove('is-collapsed', 'is-docked-right');

      if (detached) {
        const clamped = clampRoamPos(roamerX, roamerY);
        roamerX = clamped.x;
        roamerY = clamped.y;
        updateAwayTagDisplay();
        updateRoamerAria();
        if (petSlot) {
          placement = 'hero-slot';
          petSlot.classList.remove('is-empty');
          updateHeroDimensions();
          mountStageInto(petSlot);
          stage.classList.add('is-hero-slot');
          stage.classList.remove('is-top-edge', 'is-side-left', 'is-side-right', 'is-bubble-side');
        } else {
          clearPetSlotInlineSizing();
          mountStageInto(shadow);
          stage.classList.remove('is-hero-slot');
        }
        stage.classList.add('is-away');
        actor.style.opacity = '0';
        actor.style.pointerEvents = 'none';
        awayTag.classList.add('is-show');
        awayTag.style.display = 'flex';
        roamer.classList.add('is-active');
        roamer.style.display = 'block';
        renderRoamerFrame();
        if (letterOpen) positionLetterCard();
        return;
      }

      if (petSlot) {
        placement = 'hero-slot';
        petSlot.classList.remove('is-empty');
        updateHeroDimensions();
        mountStageInto(petSlot);
        stage.classList.add('is-hero-slot');
        stage.classList.remove('is-top-edge', 'is-side-left', 'is-side-right', 'is-bubble-side');
        actor.title = '薇尔莉特 · 单击/双击/长按互动，拖出可自由悬浮，右键打开菜单';
        actor.setAttribute('aria-label', '薇尔莉特伴读挂件');
        renderFrame();
        return;
      }

      // 向下兼容：未传入 petSlot 时保持外锚点兜底
      clearPetSlotInlineSizing();
      mountStageInto(shadow);
      stage.classList.remove('is-hero-slot');
      actor.title = '薇尔莉特 · 单击互动，右键打开菜单';
      actor.setAttribute('aria-label', '薇尔莉特迷你挂件');

      const hr = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const cardW = getCardWidth();
      lastCardWidth = cardW;

      const hostTop = (hr && isFinite(hr.top)) ? hr.top : 100;
      const hostLeft = (hr && isFinite(hr.left)) ? hr.left : 100;

      if (hostTop >= 78) {
        placement = 'top-edge';
        stage.classList.add('is-top-edge');
        stage.classList.toggle('is-bubble-side', hostTop < 118);
        stage.classList.remove('is-side-left', 'is-side-right');
        if (walkX === null) {
          walkX = clampWalkX(cardW - INIT_MARGIN_R, cardW);
        } else {
          walkX = clampWalkX(walkX, cardW);
        }
      } else {
        placement = hostLeft >= 76 ? 'side-left' : 'side-right';
        stage.classList.toggle('is-side-left', placement === 'side-left');
        stage.classList.toggle('is-side-right', placement === 'side-right');
        stage.classList.remove('is-top-edge', 'is-bubble-side');
        if (mode === 'walk') {
          returnToIdle();
        }
      }

      renderFrame();
    }

    // 全局监听器按需挂载，关闭/销毁时零残留
    function onDocMouseMove(e) {
      if (!enabled || !hostVisible) return;
      if (e && isFinite(e.clientX) && isFinite(e.clientY)) {
        mouseX = Number(e.clientX);
        mouseY = Number(e.clientY);
        hasMouse = true;
      }
    }

    function isEventInsideEl(e, targetEl) {
      if (!e || !targetEl) return false;
      if (typeof e.composedPath === 'function') {
        const path = e.composedPath();
        if (Array.isArray(path) && path.indexOf(targetEl) >= 0) return true;
      }
      if (e.target && typeof targetEl.contains === 'function' && targetEl.contains(e.target)) {
        return true;
      }
      return false;
    }

    function onDocPointerDown(e) {
      if (!menuOpen && !letterOpen) return;
      if (e && e.target === host && typeof e.composedPath !== 'function') return;
      if (menuOpen && !isEventInsideEl(e, menu)) closeMenu();
      if (letterOpen && !isEventInsideEl(e, letterCard)) closeLetter();
    }

    function onShadowPointerDown(e) {
      if (menuOpen && !isEventInsideEl(e, menu)) closeMenu();
      if (letterOpen && !isEventInsideEl(e, letterCard)) closeLetter();
    }

    function onDocKeyDown(e) {
      if (!e || e.key !== 'Escape') return;
      if (menuOpen || letterOpen) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (menuOpen) closeMenu();
        if (letterOpen) closeLetter();
      }
    }

    function clearLongPressTimer() {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    }

    function clearPressTimers() {
      clearLongPressTimer();
      if (pressResetTimer) {
        clearTimeout(pressResetTimer);
        pressResetTimer = null;
      }
      if (lpResetTimer) {
        clearTimeout(lpResetTimer);
        lpResetTimer = null;
      }
    }

    function clearRoamLongPressTimer() {
      if (roamLongPressTimer) {
        clearTimeout(roamLongPressTimer);
        roamLongPressTimer = null;
      }
    }

    function clearRoamPressTimers() {
      clearRoamLongPressTimer();
      if (roamPressResetTimer) {
        clearTimeout(roamPressResetTimer);
        roamPressResetTimer = null;
      }
      if (roamLpResetTimer) {
        clearTimeout(roamLpResetTimer);
        roamLpResetTimer = null;
      }
    }

    function clearDragPauseTimer() {
      if (dragPauseTimer) {
        clearTimeout(dragPauseTimer);
        dragPauseTimer = null;
      }
    }

    function resetDragWalkState(resetPose) {
      clearDragPauseTimer();
      dragWalkActive = false;
      dragLastX = 0;
      dragLastY = 0;
      dragStepDist = 0;
      dragLastMoveAt = 0;
      dragLastFrameAt = 0;
      if (resetPose) {
        if (mode === 'walk') {
          returnToIdle();
        } else {
          row = 0;
          frame = 0;
        }
      }
    }

    function scheduleDragPauseIdle() {
      clearDragPauseTimer();
      dragPauseTimer = setTimeout(function () {
        dragPauseTimer = null;
        if (destroyed || !enabled || !hostVisible) return;
        if (!detached || (!roamDragging && pressMode !== 'roam-drag')) return;
        row = 0;
        frame = 0;
        dragStepDist = 0;
        dragLastFrameAt = 0;
        renderRoamerFrame();
      }, DRAG_PAUSE_MS);
    }

    function updateDragWalkOnMove(cx, cy) {
      if (!dragWalkActive) {
        dragWalkActive = true;
        dragLastX = cx;
        dragLastY = cy;
        dragStepDist = 0;
        dragLastFrameAt = 0;
      }
      const stepDx = cx - dragLastX;
      const stepDy = cy - dragLastY;
      const stepDist = Math.hypot(stepDx, stepDy);
      dragLastX = cx;
      dragLastY = cy;
      if (stepDist < 0.5) return;

      const now = Date.now();
      dragLastMoveAt = now;
      if (Math.abs(stepDx) >= DRAG_DIR_THRESH_PX) {
        dragWalkRow = stepDx > 0 ? 1 : 2;
      } else if (dragWalkRow !== 1 && dragWalkRow !== 2) {
        dragWalkRow = 1;
      }
      row = dragWalkRow;
      // 单步距离封顶，并强制按自然步频（DRAG_WALK_FRAME_MS）每次只推进 1 帧，避免快速拖动时鬼畜跳帧
      dragStepDist = Math.min(DRAG_WALK_STEP_PX, dragStepDist + stepDist);
      if (dragStepDist >= DRAG_WALK_STEP_PX && (dragLastFrameAt === 0 || (now - dragLastFrameAt) >= DRAG_WALK_FRAME_MS)) {
        frame = (frame + 1) % FRAME_COUNTS[row];
        dragLastFrameAt = now;
        dragStepDist = 0;
      }
      scheduleDragPauseIdle();
    }

    function resetAllDragState() {
      if (pressPointerId !== null && typeof actor.releasePointerCapture === 'function') {
        try {
          if (typeof actor.hasPointerCapture !== 'function' || actor.hasPointerCapture(pressPointerId)) {
            actor.releasePointerCapture(pressPointerId);
          }
        } catch (err) { /* ignore */ }
      }
      if (roamPointerId !== null && typeof roamer.releasePointerCapture === 'function') {
        try {
          if (typeof roamer.hasPointerCapture !== 'function' || roamer.hasPointerCapture(roamPointerId)) {
            roamer.releasePointerCapture(roamPointerId);
          }
        } catch (err) { /* ignore */ }
      }
      pressMoved = false;
      pressUsedPointer = false;
      lpTriggered = false;
      clearPressTimers();
      detachPressListeners();
      roamDragging = false;
      roamDragMoved = false;
      roamUsedPointer = false;
      roamLpTriggered = false;
      clearRoamPressTimers();
      detachRoamPressListeners();
      resetDragWalkState(true);
      clearRoamEnterTimer();
      roamer.classList.remove('is-dragging');
      setSnapTargetHighlight(false);
      releaseDragShieldOnce();
    }

    function onWindowBlur() {
      closeMenu();
      hasMouse = false;
      resetAllDragState();
      if (detached) {
        renderRoamerFrame();
      }
    }

    function onWindowResize() {
      if (destroyed || !enabled || !hostVisible) return;
      if (detached || paradeActive) {
        const clamped = clampRoamPos(roamerX, roamerY);
        roamerX = clamped.x;
        roamerY = clamped.y;
        renderRoamerFrame();
      }
      if (letterOpen) {
        positionLetterCard();
      }
      if (menuOpen) {
        clampMenuToViewport();
      }
    }

    function onDocVisibilityChange() {
      if (destroyed || !enabled || !hostVisible) return;
      if (doc.visibilityState !== 'hidden') {
        syncLayout();
        renderFrame();
      }
    }

    function onWinStorage(e) {
      if (destroyed) return;
      if (!e || e.key === STORE_LETTERS || e.key === null) {
        collectedLetters = readCollectedLettersFromStorage();
      }
      if (!e || e.key === STORE_CLICKS || e.key === null) {
        totalClicks = readClicksFromStorage();
      }
      if (!e || e.key === STORE_SCALE || e.key === null) {
        const nextScale = readScaleIndexFromStorage();
        if (nextScale !== roamScaleIndex) {
          setRoamScaleIndex(nextScale, { persist: false, silent: true });
        }
      }
    }

    function bindGlobalListeners() {
      if (globalBound) return;
      globalBound = true;
      doc.addEventListener('mousemove', onDocMouseMove, { passive: true });
      doc.addEventListener('pointerdown', onDocPointerDown);
      doc.addEventListener('mousedown', onDocPointerDown);
      doc.addEventListener('keydown', onDocKeyDown);
      doc.addEventListener('visibilitychange', onDocVisibilityChange);
      if (typeof shadow.addEventListener === 'function') {
        shadow.addEventListener('pointerdown', onShadowPointerDown);
        shadow.addEventListener('mousedown', onShadowPointerDown);
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('blur', onWindowBlur);
        window.addEventListener('resize', onWindowResize);
        window.addEventListener('storage', onWinStorage);
      }
      if (typeof ResizeObserver === 'function' && card) {
        if (!cardResizeObserver) {
          cardResizeObserver = new ResizeObserver(function () {
            if (destroyed || !enabled || !hostVisible) return;
            syncLayout();
          });
        }
        try {
          cardResizeObserver.observe(card);
        } catch (e) { /* ignore */ }
      }
    }

    function unbindGlobalListeners() {
      if (!globalBound) return;
      globalBound = false;
      doc.removeEventListener('mousemove', onDocMouseMove);
      doc.removeEventListener('pointerdown', onDocPointerDown);
      doc.removeEventListener('mousedown', onDocPointerDown);
      doc.removeEventListener('keydown', onDocKeyDown);
      doc.removeEventListener('visibilitychange', onDocVisibilityChange);
      if (typeof shadow.removeEventListener === 'function') {
        shadow.removeEventListener('pointerdown', onShadowPointerDown);
        shadow.removeEventListener('mousedown', onShadowPointerDown);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('resize', onWindowResize);
        window.removeEventListener('storage', onWinStorage);
      }
      if (cardResizeObserver) {
        try {
          cardResizeObserver.disconnect();
        } catch (e) { /* ignore */ }
      }
    }

    function isNearHeroSlot() {
      if (!petSlot || !hostVisible || (card.classList && card.classList.contains('collapsed'))) {
        return false;
      }
      const sr = typeof petSlot.getBoundingClientRect === 'function' ? petSlot.getBoundingClientRect() : null;
      if (!sr || !isFinite(sr.width) || sr.width <= 0 || !isFinite(sr.height) || sr.height <= 0) {
        return false;
      }
      const d = getRoamDim();
      const rCx = roamerX + d.w / 2;
      const rCy = roamerY + d.h / 2;
      if (rCx >= sr.left && rCx <= sr.right && rCy >= sr.top && rCy <= sr.bottom) {
        return true;
      }
      const sCx = sr.left + sr.width / 2;
      const sCy = sr.top + sr.height / 2;
      return Math.hypot(rCx - sCx, rCy - sCy) <= MAGNET_SNAP_DIST;
    }

    function beginPanelDetachDrag(cx, cy) {
      acquireDragShieldOnce();
      const d = getRoamDim();
      const clamped = clampRoamPos(cx - d.w / 2, cy - d.h / 2, d);
      const dragMsg = dragStartBag.next();
      lastEasterEgg = 'drag-detach';
      detachToPage({
        x: clamped.x,
        y: clamped.y,
        dragging: true,
        silent: true,
        phrase: dragMsg,
        durationMs: 2200
      });
      roamGrabOffX = Math.max(0, Math.min(d.w, cx - roamerX));
      roamGrabOffY = Math.max(0, Math.min(d.h, cy - roamerY));
      roamer.classList.add('is-dragging');
      dragWalkActive = true;
      dragLastX = pressDownX;
      dragLastY = pressDownY;
      dragStepDist = 0;
      dragLastMoveAt = 0;
      dragLastFrameAt = 0;
      updateDragWalkOnMove(cx, cy);
      setSnapTargetHighlight(isNearHeroSlot());
      renderRoamerFrame();
    }

    function movePanelDetachDrag(cx, cy) {
      if (!detached) return;
      const d = getRoamDim();
      const clamped = clampRoamPos(cx - roamGrabOffX, cy - roamGrabOffY, d);
      roamerX = clamped.x;
      roamerY = clamped.y;
      updateDragWalkOnMove(cx, cy);
      setSnapTargetHighlight(isNearHeroSlot());
      renderRoamerFrame();
    }

    function finishActiveRoamDrag() {
      roamer.classList.remove('is-dragging');
      const nearSlot = isNearHeroSlot();
      setSnapTargetHighlight(false);
      if (nearSlot) {
        lastEasterEgg = 'magnet-attach';
        attachToPanel({ message: '我回来啦！' });
        return;
      }
      resetDragWalkState(true);
      const clamped = clampRoamPos(roamerX, roamerY);
      roamerX = clamped.x;
      roamerY = clamped.y;
      renderRoamerFrame();
      showRoamBubble(dragDropBag.next(), 2000);
      if (letterOpen) {
        positionLetterCard();
      }
    }

    // 收起态耳标拖动追踪 & 展开态长按/拖出变身自由桌宠追踪
    function onPressMove(e) {
      if (!pressActive) return;
      if (pressUsedPointer && pressPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== null && e.pointerId !== pressPointerId) {
        return;
      }
      const cx = e && isFinite(e.clientX) ? Number(e.clientX) : pressDownX;
      const cy = e && isFinite(e.clientY) ? Number(e.clientY) : pressDownY;

      if (pressMode === 'roam-drag') {
        movePanelDetachDrag(cx, cy);
        return;
      }

      const dx = cx - pressDownX;
      const dy = cy - pressDownY;
      const dist = Math.hypot(dx, dy);
      const moveThresh = pressMode === 'longpress' ? LONG_PRESS_MOVE_PX : 3;
      if (dist >= moveThresh || Math.abs(dx) >= moveThresh || Math.abs(dy) >= moveThresh) {
        pressMoved = true;
        if (pressMode === 'longpress') {
          clearLongPressTimer();
          if (dist >= DETACH_DRAG_PX && placement !== 'collapsed' && !detached) {
            pressMode = 'roam-drag';
            beginPanelDetachDrag(cx, cy);
          }
        }
      }
    }

    function onPressEnd(e) {
      if (!pressActive) return;
      if (pressUsedPointer && pressPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== null && e.pointerId !== pressPointerId) {
        return;
      }
      if (pressPointerId !== null && typeof actor.releasePointerCapture === 'function') {
        try {
          if (typeof actor.hasPointerCapture !== 'function' || actor.hasPointerCapture(pressPointerId)) {
            actor.releasePointerCapture(pressPointerId);
          }
        } catch (err) { /* ignore */ }
      }
      clearLongPressTimer();
      const wasRoamDrag = pressMode === 'roam-drag';
      const wasLongPress = pressMode === 'longpress' && lpTriggered;
      const wasMoved = pressMoved;
      pressActive = false;
      pressMode = '';
      pressPointerId = null;
      detachPressListeners();
      releaseDragShieldOnce();
      if (wasRoamDrag) {
        finishActiveRoamDrag();
      }
      if (pressResetTimer) clearTimeout(pressResetTimer);
      pressResetTimer = setTimeout(function () {
        pressResetTimer = null;
        pressUsedPointer = false;
        if (wasMoved) pressMoved = false;
      }, 0);
      if (wasLongPress) {
        if (lpResetTimer) clearTimeout(lpResetTimer);
        lpResetTimer = setTimeout(function () {
          lpResetTimer = null;
          lpTriggered = false;
        }, 0);
      }
    }

    function attachPressListeners() {
      if (pressBound) return;
      pressBound = true;
      doc.addEventListener('pointermove', onPressMove);
      doc.addEventListener('pointerup', onPressEnd);
      doc.addEventListener('pointercancel', onPressEnd);
      doc.addEventListener('mousemove', onPressMove);
      doc.addEventListener('mouseup', onPressEnd);
    }

    function detachPressListeners() {
      if (!pressBound) return;
      pressBound = false;
      pressActive = false;
      pressMode = '';
      pressPointerId = null;
      doc.removeEventListener('pointermove', onPressMove);
      doc.removeEventListener('pointerup', onPressEnd);
      doc.removeEventListener('pointercancel', onPressEnd);
      doc.removeEventListener('mousemove', onPressMove);
      doc.removeEventListener('mouseup', onPressEnd);
    }

    function startLongPressTimer() {
      clearLongPressTimer();
      longPressTimer = setTimeout(function () {
        longPressTimer = null;
        if (destroyed || !enabled || !hostVisible || !pressActive || pressMoved || pressMode !== 'longpress' || placement === 'collapsed') return;
        lpTriggered = true;
        openLetter();
      }, LONG_PRESS_MS);
    }

    // 自由态本体拖拽 & 长按追踪
    function onRoamPressMove(e) {
      if (!roamPressActive) return;
      if (roamUsedPointer && roamPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== null && e.pointerId !== roamPointerId) {
        return;
      }
      const cx = e && isFinite(e.clientX) ? Number(e.clientX) : roamDownX;
      const cy = e && isFinite(e.clientY) ? Number(e.clientY) : roamDownY;
      const dx = cx - roamDownX;
      const dy = cy - roamDownY;
      const dist = Math.hypot(dx, dy);

      if (!roamDragging && dist >= ROAM_DRAG_MOVE_PX) {
        clearRoamLongPressTimer();
        roamDragMoved = true;
        roamDragging = true;
        if (paradeActive && !detached) {
          paradeActive = false;
          paradePhase = 'idle';
          paradeLeaveTicks = 0;
          detached = true;
          updateAwayTagDisplay();
          updateRoamerAria();
        }
        roamer.classList.add('is-dragging');
        if (mode !== 'idle') {
          returnToIdle();
        }
        dragWalkActive = true;
        dragLastX = roamDownX;
        dragLastY = roamDownY;
        dragStepDist = 0;
        dragLastMoveAt = 0;
        dragLastFrameAt = 0;
        showRoamBubble(dragStartBag.next(), 2200);
      }

      if (roamDragging) {
        const d = getRoamDim();
        const clamped = clampRoamPos(cx - roamGrabOffX, cy - roamGrabOffY, d);
        roamerX = clamped.x;
        roamerY = clamped.y;
        updateDragWalkOnMove(cx, cy);
        setSnapTargetHighlight(isNearHeroSlot());
        renderRoamerFrame();
      }
    }

    function onRoamPressEnd(e) {
      if (!roamPressActive) return;
      if (roamUsedPointer && roamPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== null && e.pointerId !== roamPointerId) {
        return;
      }
      if (roamPointerId !== null && typeof roamer.releasePointerCapture === 'function') {
        try {
          if (typeof roamer.hasPointerCapture !== 'function' || roamer.hasPointerCapture(roamPointerId)) {
            roamer.releasePointerCapture(roamPointerId);
          }
        } catch (err) { /* ignore */ }
      }
      clearRoamLongPressTimer();
      const wasDragging = roamDragging;
      const wasMoved = roamDragMoved;
      const wasLp = roamLpTriggered;
      roamDragging = false;
      roamPressActive = false;
      roamPointerId = null;
      detachRoamPressListeners();
      releaseDragShieldOnce();

      if (wasDragging) {
        finishActiveRoamDrag();
      }

      if (roamPressResetTimer) clearTimeout(roamPressResetTimer);
      roamPressResetTimer = setTimeout(function () {
        roamPressResetTimer = null;
        roamUsedPointer = false;
        if (wasMoved) roamDragMoved = false;
      }, 0);

      if (wasLp) {
        if (roamLpResetTimer) clearTimeout(roamLpResetTimer);
        roamLpResetTimer = setTimeout(function () {
          roamLpResetTimer = null;
          roamLpTriggered = false;
        }, 0);
      }
    }

    function attachRoamPressListeners() {
      if (roamPressBound) return;
      roamPressBound = true;
      doc.addEventListener('pointermove', onRoamPressMove);
      doc.addEventListener('pointerup', onRoamPressEnd);
      doc.addEventListener('pointercancel', onRoamPressEnd);
      doc.addEventListener('mousemove', onRoamPressMove);
      doc.addEventListener('mouseup', onRoamPressEnd);
    }

    function detachRoamPressListeners() {
      if (!roamPressBound) return;
      roamPressBound = false;
      roamPressActive = false;
      roamDragging = false;
      roamPointerId = null;
      doc.removeEventListener('pointermove', onRoamPressMove);
      doc.removeEventListener('pointerup', onRoamPressEnd);
      doc.removeEventListener('pointercancel', onRoamPressEnd);
      doc.removeEventListener('mousemove', onRoamPressMove);
      doc.removeEventListener('mouseup', onRoamPressEnd);
    }

    function startRoamLongPressTimer() {
      clearRoamLongPressTimer();
      roamLongPressTimer = setTimeout(function () {
        roamLongPressTimer = null;
        if (destroyed || !enabled || !hostVisible || !roamPressActive || roamDragMoved || !detached) return;
        roamLpTriggered = true;
        openLetter();
      }, LONG_PRESS_MS);
    }

    // 共享点击交互逻辑（面板态 actor 与自由态 roamer 均走统一彩蛋与 5 动作轮换）
    function handleCharacterClick() {
      const now = Date.now();
      totalClicks += 1;
      safeStorageSet(STORE_CLICKS, String(totalClicks));

      pokeTimestamps = pokeTimestamps.filter(function (ts) { return now - ts <= POKE_WINDOW_MS; });
      pokeTimestamps.push(now);

      // 彩蛋 3：累计点击达 10 / 25 / 50 / ... 次弹出迷你信笺卡
      if (LETTER_MILESTONES.indexOf(totalClicks) >= 0) {
        openLetter();
        return;
      }

      // 彩蛋 6：本会话首次点击四时段问候（清晨 05:30-08:30 / 午后 13:00-16:30 / 傍晚 17:30-20:30 / 深夜 00:00-05:00）
      if (!timeGreetChecked) {
        timeGreetChecked = true;
        const d = safeGetNow();
        const hour = d.getHours();
        const minute = d.getMinutes();
        const totalMin = hour * 60 + minute;
        let bucket = '';
        let eggName = '';
        if (totalMin >= 0 && totalMin < 300) {
          bucket = 'night';
          eggName = 'time-night';
        } else if (totalMin >= 330 && totalMin <= 510) {
          bucket = 'morning';
          eggName = 'time-morning';
        } else if (totalMin >= 780 && totalMin <= 990) {
          bucket = 'afternoon';
          eggName = 'time-afternoon';
        } else if (totalMin >= 1050 && totalMin <= 1230) {
          bucket = 'evening';
          eggName = 'time-evening';
        }
        if (bucket) {
          lastEasterEgg = eggName;
          const gIdx = readGreetIdxFromStorage();
          let greetMsg;
          if (gIdx === 0) {
            greetMsg = timeBags[bucket].next();
          } else {
            // 跨会话按持久化索引推进时也保持洗牌袋风格
            const pool = TIME_GREETINGS[bucket];
            greetMsg = pool[gIdx % pool.length];
          }
          safeStorageSet(STORE_GREET_IDX, String((gIdx + 1) % 120));
          if (!paradeActive || detached) {
            if (bucket === 'morning') startWave(2);
            else if (bucket === 'afternoon') startSmile(2);
            else startNod(1);
            spawnActorParticles('gold', 8);
            showBubble(greetMsg, 2800);
          }
          return;
        }
      }

      // 彩蛋 1：3000ms 内连续单击 >= 5 次触发连戳害羞（冷却 6000ms）
      if (!letterOpen && pokeTimestamps.length >= POKE_COUNT && (lastShyAt === null || (now - lastShyAt) >= POKE_COOLDOWN_MS)) {
        lastShyAt = now;
        pokeTimestamps = [];
        lastEasterEgg = 'shy-poke';
        const shyMsg = shyBag.next();
        if (detached) {
          spawnRoamerParticles('pink', 10);
          startNod(1);
          showRoamBubble(shyMsg, 2600);
        } else {
          spawnActorParticles('pink', 10);
          if (!startParade({ style: 'shy', theme: 'pink', text: shyMsg, particleCount: 10 })) {
            startNod(1);
            showBubble(shyMsg, 2600);
          }
        }
        return;
      }

      if (paradeActive && !detached) return;

      // 单击：依次轮换 5 种互动动作与洗牌袋短句（2.4s 气泡）
      const spec = CLICK_ACTIONS[clickIdx % CLICK_ACTIONS.length];
      clickIdx = (clickIdx + 1) % CLICK_ACTIONS.length;
      const phrase = actionBags[spec.action].next();
      if (spec.action === 'jump') startJump();
      else if (spec.action === 'nod') startNod(1);
      else if (spec.action === 'listen') startListen(2);
      else if (spec.action === 'smile') startSmile(2);
      else startWave(2);
      showBubble(phrase, 2400);
    }

    // 共享上半身摸头杀检测逻辑
    function handlePatMouseMove(e, targetEl, fallbackBox) {
      if (!e || !isFinite(e.clientX) || !isFinite(e.clientY)) return;
      let rect = typeof targetEl.getBoundingClientRect === 'function' ? targetEl.getBoundingClientRect() : null;
      if (!rect || !isFinite(rect.height) || rect.height <= 0 || !isFinite(rect.width) || rect.width <= 0) {
        rect = fallbackBox || null;
      }
      if (!rect || !isFinite(rect.height) || rect.height <= 0 || !isFinite(rect.width) || rect.width <= 0) return;

      const x = Number(e.clientX);
      const y = Number(e.clientY);
      const effectiveH = fallbackBox ? Math.max(rect.height, fallbackBox.height) : rect.height;
      const upperLimit = rect.top + effectiveH * PAT_UPPER_RATIO;
      if (y > upperLimit || y < rect.top - 4) {
        patDir = 0;
        patReversals = [];
        return;
      }

      const now = Date.now();
      patReversals = patReversals.filter(function (ts) { return now - ts <= PAT_WINDOW_MS; });

      if (patDir === 0) {
        if (patAnchorX === 0 && patExtremeX === 0) {
          patAnchorX = x;
          patExtremeX = x;
          return;
        }
        if (x - patAnchorX >= PAT_MIN_STEP) {
          patDir = 1;
          patExtremeX = x;
        } else if (patAnchorX - x >= PAT_MIN_STEP) {
          patDir = -1;
          patExtremeX = x;
        }
        return;
      }

      if (patDir === 1) {
        if (x > patExtremeX) {
          patExtremeX = x;
        } else if (patExtremeX - x >= PAT_MIN_STEP) {
          patDir = -1;
          patExtremeX = x;
          patReversals.push(now);
        }
      } else if (patDir === -1) {
        if (x < patExtremeX) {
          patExtremeX = x;
        } else if (x - patExtremeX >= PAT_MIN_STEP) {
          patDir = 1;
          patExtremeX = x;
          patReversals.push(now);
        }
      }

      if (patReversals.length >= PAT_REVERSALS) {
        if (lastPatAt !== null && (now - lastPatAt) < PAT_COOLDOWN_MS) return;
        lastPatAt = now;
        patReversals = [];
        patDir = 0;
        patAnchorX = x;
        patExtremeX = x;
        lastEasterEgg = 'head-pat';
        const patMsg = patBag.next();
        startSmile(2);
        spawnActorParticles('gold', 8);
        showBubble(patMsg, 2800);
      }
    }

    actor.addEventListener('pointerdown', function (e) {
      if (!enabled || destroyed) return;
      if (e && e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
      if (e && e.pointerType !== 'mouse' && typeof e.button === 'number' && e.button !== 0 && e.button !== -1) return;
      closeMenu();

      if (pressResetTimer) {
        clearTimeout(pressResetTimer);
        pressResetTimer = null;
      }
      if (lpResetTimer) {
        clearTimeout(lpResetTimer);
        lpResetTimer = null;
      }
      lpTriggered = false;
      pressUsedPointer = true;
      pressActive = true;
      pressMoved = false;
      pressDownX = e && isFinite(e.clientX) ? Number(e.clientX) : 0;
      pressDownY = e && isFinite(e.clientY) ? Number(e.clientY) : 0;
      const pid = (e && e.pointerId !== undefined && e.pointerId !== null) ? e.pointerId : 1;
      pressPointerId = pid;

      if (placement === 'collapsed') {
        pressMode = 'drag';
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof actor.setPointerCapture === 'function') {
          try { actor.setPointerCapture(pid); } catch (err) { /* ignore */ }
        }
        attachPressListeners();
        if (typeof cfg.onStartDrag === 'function') {
          cfg.onStartDrag(e, pid);
        }
        return;
      }

      pressMode = 'longpress';
      if (typeof actor.setPointerCapture === 'function') {
        try { actor.setPointerCapture(pid); } catch (err) { /* ignore */ }
      }
      attachPressListeners();
      startLongPressTimer();
    });

    actor.addEventListener('mousedown', function (e) {
      if (!enabled || destroyed) return;
      if (pressUsedPointer || pressActive) return;
      if (e && typeof e.button === 'number' && e.button !== 0) return;
      closeMenu();

      if (lpResetTimer) {
        clearTimeout(lpResetTimer);
        lpResetTimer = null;
      }
      lpTriggered = false;
      pressActive = true;
      pressMoved = false;
      pressPointerId = null;
      pressDownX = e && isFinite(e.clientX) ? Number(e.clientX) : 0;
      pressDownY = e && isFinite(e.clientY) ? Number(e.clientY) : 0;

      if (placement === 'collapsed') {
        pressMode = 'drag';
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        attachPressListeners();
        if (typeof cfg.onStartDrag === 'function') {
          cfg.onStartDrag(e, null);
        }
        return;
      }

      pressMode = 'longpress';
      attachPressListeners();
      startLongPressTimer();
    });

    // 彩蛋 2：面板角色上半身摸头杀
    actor.addEventListener('mousemove', function (e) {
      if (!enabled || destroyed || !hostVisible || placement === 'collapsed' || paradeActive || detached || isRunning || pressActive) return;
      handlePatMouseMove(e, actor, null);
    });

    actor.addEventListener('click', function (e) {
      if (!enabled || destroyed) return;
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();

      if (placement === 'collapsed') {
        if (pressMoved) {
          pressMoved = false;
          return;
        }
        pressMoved = false;
        if (typeof cfg.onExpand === 'function') {
          cfg.onExpand();
        }
        syncLayout();
        startWave(2);
        return;
      }

      if (pressMoved) {
        pressMoved = false;
        return;
      }

      if (lpTriggered) {
        lpTriggered = false;
        if (lpResetTimer) {
          clearTimeout(lpResetTimer);
          lpResetTimer = null;
        }
        return;
      }

      handleCharacterClick();
    });

    actor.addEventListener('dblclick', function (e) {
      if (!enabled || destroyed) return;
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      if (placement === 'collapsed' || paradeActive || detached) return;
      startWave(3);
      showBubble('很高兴见到您！', 2400);
    });

    actor.addEventListener('mouseenter', function () {
      if (!enabled || destroyed || !hostVisible) return;
      if (placement !== 'hero-slot' || paradeActive || detached) return;
      if (mode !== 'idle' || isRunning || menuOpen) return;
      const now = Date.now();
      if (lastHoverGreetAt !== null && (now - lastHoverGreetAt) < HOVER_GREET_COOLDOWN_MS) return;
      lastHoverGreetAt = now;
      hoverGreetToggle = !hoverGreetToggle;
      if (hoverGreetToggle) startSmile(1);
      else startNod(1);
    });

    actor.addEventListener('contextmenu', function (e) {
      if (!enabled || destroyed) return;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      openMenu(e ? e.clientX : 0, e ? e.clientY : 0, actor);
    });

    actor.addEventListener('keydown', function (e) {
      if (!enabled || destroyed || !e) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        actor.click();
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        openMenu(0, 0, actor);
      }
    });

    awayTag.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      if (detached) {
        attachToPanel({ message: '我回来啦！' });
      } else {
        recallFromParade({ walkBack: false });
      }
    });

    // 自由态 / 外出本体交互：拖拽、滚轮缩放、单击 5 动作、双击挥手、摸头杀、长按收信笺、右键菜单
    roamer.addEventListener('pointerdown', function (e) {
      if (!enabled || destroyed || (!detached && !paradeActive)) return;
      if (e && e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
      if (e && e.pointerType !== 'mouse' && typeof e.button === 'number' && e.button !== 0 && e.button !== -1) return;
      closeMenu();

      if (roamPressResetTimer) {
        clearTimeout(roamPressResetTimer);
        roamPressResetTimer = null;
      }
      if (roamLpResetTimer) {
        clearTimeout(roamLpResetTimer);
        roamLpResetTimer = null;
      }
      if (detached && mode === 'walk') {
        returnToIdle();
        renderFrame();
      }
      roamLpTriggered = false;
      roamUsedPointer = true;
      roamPressActive = true;
      roamDragging = false;
      roamDragMoved = false;
      roamDownX = e && isFinite(e.clientX) ? Number(e.clientX) : 0;
      roamDownY = e && isFinite(e.clientY) ? Number(e.clientY) : 0;
      const d = getRoamDim();
      const rawOffX = roamDownX - roamerX;
      const rawOffY = roamDownY - roamerY;
      roamGrabOffX = (rawOffX >= 0 && rawOffX <= d.w) ? rawOffX : d.w / 2;
      roamGrabOffY = (rawOffY >= 0 && rawOffY <= d.h) ? rawOffY : d.h / 2;
      const pid = (e && e.pointerId !== undefined && e.pointerId !== null) ? e.pointerId : 1;
      roamPointerId = pid;
      if (typeof roamer.setPointerCapture === 'function') {
        try { roamer.setPointerCapture(pid); } catch (err) { /* ignore */ }
      }
      attachRoamPressListeners();
      acquireDragShieldOnce();
      if (detached) {
        startRoamLongPressTimer();
      }
    });

    roamer.addEventListener('mousedown', function (e) {
      if (!enabled || destroyed || (!detached && !paradeActive)) return;
      if (roamUsedPointer || roamPressActive) return;
      if (e && typeof e.button === 'number' && e.button !== 0) return;
      closeMenu();

      if (roamLpResetTimer) {
        clearTimeout(roamLpResetTimer);
        roamLpResetTimer = null;
      }
      roamLpTriggered = false;
      roamPressActive = true;
      roamDragging = false;
      roamDragMoved = false;
      roamPointerId = null;
      roamDownX = e && isFinite(e.clientX) ? Number(e.clientX) : 0;
      roamDownY = e && isFinite(e.clientY) ? Number(e.clientY) : 0;
      const d = getRoamDim();
      const rawOffX = roamDownX - roamerX;
      const rawOffY = roamDownY - roamerY;
      roamGrabOffX = (rawOffX >= 0 && rawOffX <= d.w) ? rawOffX : d.w / 2;
      roamGrabOffY = (rawOffY >= 0 && rawOffY <= d.h) ? rawOffY : d.h / 2;
      attachRoamPressListeners();
      acquireDragShieldOnce();
      if (detached) {
        startRoamLongPressTimer();
      }
    });

    roamer.addEventListener('mousemove', function (e) {
      if (!enabled || destroyed || !hostVisible || !detached || paradeActive || isRunning || roamPressActive || roamDragging) return;
      const d = getRoamDim();
      handlePatMouseMove(e, roamer, { left: roamerX, top: roamerY, width: d.w, height: d.h });
    });

    roamer.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      if (roamDragMoved) {
        roamDragMoved = false;
        return;
      }
      if (roamLpTriggered) {
        roamLpTriggered = false;
        if (roamLpResetTimer) {
          clearTimeout(roamLpResetTimer);
          roamLpResetTimer = null;
        }
        return;
      }
      if (detached) {
        handleCharacterClick();
        return;
      }
      if (!paradeActive) return;
      if (paradePhase !== 'walk-back') {
        beginWalkBack(true);
      } else {
        showRoamBubble('好的，我这就回去！');
      }
    });

    roamer.addEventListener('dblclick', function (e) {
      if (!enabled || destroyed || !detached) return;
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startWave(3);
      showBubble('很高兴见到您！', 2400);
    });

    roamer.addEventListener('wheel', function (e) {
      if (!enabled || destroyed || (!detached && !paradeActive)) return;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const dy = (e && isFinite(e.deltaY)) ? Number(e.deltaY) : 0;
      if (dy === 0) return;
      stepRoamScale(dy < 0 ? 1 : -1);
    }, { passive: false });

    roamer.addEventListener('contextmenu', function (e) {
      if (!enabled || destroyed) return;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      openMenu(e ? e.clientX : 0, e ? e.clientY : 0, roamer);
    });

    roamer.addEventListener('keydown', function (e) {
      if (!enabled || destroyed || !e) return;
      if (e.key === 'Enter' || e.key === ' ') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        roamer.click();
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        openMenu(0, 0, roamer);
      }
    });

    letterCloseBtn.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeLetter();
    });

    letterPrevBtn.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      flipPrevLetter();
    });

    letterNextBtn.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      flipNextLetter();
    });

    // 右键分组菜单事件
    itemWave.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startWave(2);
    });

    itemJump.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startJump();
    });

    itemNod.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startNod(1);
    });

    itemListen.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startListen(2);
    });

    itemSmile.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startSmile(2);
    });

    itemThink.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startThink(true, true);
    });

    itemLook.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startLook(MANUAL_LOOK_TICKS);
    });

    itemWalk.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      startWalk(true);
    });

    itemLetter.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      openLetter();
    });

    itemAutoRoam.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      const nextWalk = !walkEnabled;
      setWalkEnabled(nextWalk);
      if (nextWalk) {
        const msg = autoRoamBag.next();
        if (!detached) {
          detachToPage({ phrase: msg, durationMs: 2200 });
        } else {
          showRoamBubble(msg, 1800);
        }
        startWalk();
      } else if (detached) {
        showRoamBubble('好的，我先停下来陪您。', 1800);
      }
    });

    itemDetach.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      if (detached) {
        lastEasterEgg = 'menu-attach';
        attachToPanel({ message: attachBag.next() });
      } else {
        lastEasterEgg = 'menu-detach';
        if (!detachToPage({ phrase: breezeBag.next(), durationMs: 2400 })) {
          startWave(2);
          showBubble('随时为您效劳。', 2000);
        }
      }
    });

    itemZoomIn.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      stepRoamScale(1);
    });

    itemZoomOut.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      stepRoamScale(-1);
    });

    itemZoomReset.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      resetRoamScale();
    });

    itemHide.addEventListener('click', function (e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      closeMenu();
      safeStorageSet(STORE_PET, '0');
      setEnabled(false);
      if (typeof cfg.onToggleEnabled === 'function') {
        cfg.onToggleEnabled(false);
      }
    });

    function setEnabled(on) {
      if (destroyed) return;
      const next = !!on;
      enabled = next;
      if (!next) {
        stopTimer();
        unbindGlobalListeners();
        resetAllDragState();
        closeMenu();
        closeLetter();
        detached = false;
        endParade(true);
        clearAllParticles();
        hideBubble();
        returnToIdle();
        clearPetSlotInlineSizing();
        if (petSlot) petSlot.classList.add('is-empty');
        card.classList.remove('uh-violet-collapsed');
        stage.classList.remove('is-hero-slot', 'is-collapsed', 'is-docked-right', 'is-top-edge', 'is-side-left', 'is-side-right', 'is-bubble-side');
        stage.style.display = 'none';
        return;
      }

      bindGlobalListeners();
      syncLayout();
      if (isRunning) {
        startThink(true, false);
        if (runningText) showBubble(runningText, 0);
      }
      if (hostVisible) {
        startTimer();
      }
    }

    function setWalkEnabled(on, setOpts) {
      walkEnabled = !!on;
      if (!setOpts || setOpts.persist !== false) {
        safeStorageSet(STORE_WALK, walkEnabled ? '1' : '0');
      }
      if (typeof cfg.onToggleWalk === 'function') {
        cfg.onToggleWalk(walkEnabled);
      }
      if (!walkEnabled && mode === 'walk') {
        returnToIdle();
        renderFrame();
      } else if (walkEnabled && mode === 'idle') {
        if (detached) {
          idleTicks = 0;
          autoRoamNextTick = 12;
        } else if (placement === 'hero-slot') {
          idleTicks = 0;
          nextWalkTick = 24;
        } else if (placement === 'top-edge') {
          idleTicks = 0;
          nextWalkTick = 12;
        }
      }
    }

    function setRunning(running, text) {
      const next = !!running;
      isRunning = next;
      runningText = next ? formatRunningPhrase(text) : '';
      dot.classList.toggle('is-run', next);
      stage.classList.toggle('is-running', next);

      if (!enabled || destroyed) return;

      if (next) {
        if (paradeActive && !detached) {
          endParade(true);
        }
        celebrating = false;
        if (celebrateTimer) {
          clearTimeout(celebrateTimer);
          celebrateTimer = null;
        }
        startThink(true, false);
        showBubble(runningText, 0);
      } else {
        if (!celebrating && (!paradeActive || detached)) {
          hideBubble();
          if (mode === 'think') {
            returnToIdle();
            renderFrame();
          }
        }
      }
    }

    function celebrate(text, meta) {
      if (!enabled || destroyed) return;
      if (celebrateTimer) {
        clearTimeout(celebrateTimer);
        celebrateTimer = null;
      }

      const m = meta && typeof meta === 'object' ? meta : {};
      const hasScore = typeof m.score === 'number' && isFinite(m.score);
      const score = hasScore ? m.score : null;
      const isSubmission = !!m.isSubmission;

      let hitMilestone = 0;
      if (isSubmission) {
        sessionSubmits += 1;
        if (sessionSubmits === 3 || sessionSubmits === 5 || sessionSubmits === 8) {
          hitMilestone = sessionSubmits;
        }
      }
      const hitHighScore = score !== null && score >= 98;

      if (hitHighScore || hitMilestone) {
        let msg = '';
        let theme = 'violet';
        let pCount = 12;

        if (hitHighScore && hitMilestone) {
          lastEasterEgg = 'score-milestone';
          const scoreLabel = score >= 100 ? '100 分满分' : (score + ' 分佳绩');
          msg = scoreLabel + ' · 已连克 ' + hitMilestone + ' 节！太了不起了！';
        } else if (hitHighScore) {
          if (score >= 100) {
            lastEasterEgg = 'score-100';
            msg = score100Bag.next();
          } else {
            lastEasterEgg = 'score-98';
            msg = score98Bag.next().replace('{score}', String(score));
          }
        } else {
          lastEasterEgg = 'milestone-' + hitMilestone;
          theme = 'gold';
          pCount = 10;
          const mBag = milestoneBags[hitMilestone];
          msg = mBag ? mBag.next() : ('已连克 ' + hitMilestone + ' 节！这份专注令我由衷钦佩！');
        }

        celebrating = true;
        if (detached) {
          // 自由悬浮态原地高光庆祝 + 撒花瓣，不强拉回面板
          spawnRoamerParticles(theme, pCount);
          startJump();
          showRoamBubble(msg, 3600);
          celebrateTimer = setTimeout(function () {
            celebrateTimer = null;
            celebrating = false;
          }, 3600);
          return;
        }

        spawnActorParticles(theme, pCount);
        const paraded = startParade({
          style: 'celebrate',
          theme: theme,
          text: msg,
          particleCount: pCount
        });
        if (!paraded) {
          startJump();
          showBubble(msg, 3600);
          celebrateTimer = setTimeout(function () {
            celebrateTimer = null;
            celebrating = false;
          }, 3600);
        }
        return;
      }

      startJump();
      if (detached) {
        spawnRoamerParticles('violet', 6);
      }
      showBubble(String(text || '').trim() || '已完成！', 3200);
      celebrating = true;
      celebrateTimer = setTimeout(function () {
        celebrateTimer = null;
        celebrating = false;
      }, 3200);
    }

    function reactModeSwitch(workMode) {
      if (!enabled || destroyed || isRunning || (paradeActive && !detached)) return;
      const isAi = String(workMode || '').toLowerCase() === 'ai';
      startNod(1);
      showBubble(isAi ? modeAiBag.next() : modeBasicBag.next(), 1800);
    }

    function reactThemeToggle(theme) {
      if (!enabled || destroyed || isRunning) return;
      const now = Date.now();
      themeToggleTimestamps = themeToggleTimestamps.filter(function (ts) {
        return now - ts <= THEME_SPAM_WINDOW_MS;
      });
      themeToggleTimestamps.push(now);

      if (themeToggleTimestamps.length >= THEME_SPAM_COUNT && (lastThemeSpamAt === null || (now - lastThemeSpamAt) >= THEME_SPAM_COOLDOWN_MS)) {
        lastThemeSpamAt = now;
        themeToggleTimestamps = [];
        lastEasterEgg = 'theme-spam';
        const spamMsg = themeSpamBag.next();
        spawnActorParticles('gold', 8);
        if (paradeActive && !detached) {
          showRoamBubble(spamMsg);
        } else {
          startListen(2);
          showBubble(spamMsg, 2800);
        }
        return;
      }

      if (paradeActive && !detached) return;
      const isDark = String(theme || '').toLowerCase() === 'dark';
      if (isDark) {
        startNod(1);
        showBubble(themeDarkBag.next(), 2200);
      } else {
        startWave(1);
        showBubble(themeLightBag.next(), 2200);
      }
    }

    function resetProgress() {
      collectedLetters = [];
      totalClicks = 0;
      letterCycleIdx = 0;
      currentLetterIdx = 0;
      sessionSubmits = 0;
      pokeTimestamps = [];
      patReversals = [];
      themeToggleTimestamps = [];
      lastEasterEgg = '';
      timeGreetChecked = false;
      for (let i = 0; i < CLICK_ACTIONS.length; i++) {
        actionBags[CLICK_ACTIONS[i].action].reset();
      }
      shyBag.reset();
      patBag.reset();
      dragStartBag.reset();
      dragDropBag.reset();
      autoRoamBag.reset();
      attachBag.reset();
      timeBags.morning.reset();
      timeBags.afternoon.reset();
      timeBags.evening.reset();
      timeBags.night.reset();
      score100Bag.reset();
      score98Bag.reset();
      milestoneBags[3].reset();
      milestoneBags[5].reset();
      milestoneBags[8].reset();
      themeDarkBag.reset();
      themeLightBag.reset();
      themeSpamBag.reset();
      modeAiBag.reset();
      modeBasicBag.reset();
      thinkBag.reset();
      breezeBag.reset();
      safeStorageRemove(STORE_SCALE);
      safeStorageRemove(STORE_GREET_IDX);
      setRoamScaleIndex(DEFAULT_ROAM_SCALE_INDEX, { persist: false, silent: true });
      closeLetter();
    }

    function triggerAction(name) {
      if (!enabled || destroyed) return;
      const act = String(name || '').toLowerCase();
      if (act === 'wave') {
        startWave(2);
      } else if (act === 'jump') {
        startJump();
      } else if (act === 'nod') {
        startNod(1);
      } else if (act === 'listen') {
        startListen(2);
      } else if (act === 'smile') {
        startSmile(2);
      } else if (act === 'think') {
        startThink(true, true);
      } else if (act === 'look') {
        startLook(MANUAL_LOOK_TICKS);
      } else if (act === 'walk') {
        startWalk(true);
      } else if (act === 'letter') {
        openLetter();
      } else if (act === 'detach') {
        detachToPage();
      } else if (act === 'attach') {
        attachToPanel({ message: '我回来啦！' });
      } else if (act === 'zoom-in') {
        stepRoamScale(1);
      } else if (act === 'zoom-out') {
        stepRoamScale(-1);
      } else if (act === 'zoom-reset') {
        resetRoamScale();
      } else if (act === 'parade') {
        lastEasterEgg = 'menu-parade';
        startParade({ style: 'breeze', theme: 'breeze', text: breezeBag.next(), particleCount: 8 });
      } else if (act === 'idle') {
        returnToIdle();
        renderFrame();
      }
    }

    function setVisible(visible) {
      if (destroyed) return;
      hostVisible = !!visible;
      if (!hostVisible) {
        closeMenu();
        closeLetter();
        resetAllDragState();
        endParade(true);
        if (detached) {
          roamer.classList.remove('is-active', 'is-entering', 'is-leaving', 'is-dragging');
          roamer.style.display = 'none';
        }
        clearAllParticles();
        hideBubble();
        stopTimer();
        return;
      }
      if (enabled) {
        syncLayout();
        startTimer();
      }
    }

    function getState() {
      const dim = getRoamDim();
      const inTimedParade = paradeActive && !detached;
      const curHeroWalkX = heroWalkX === null
        ? clampHeroWalkX(null, heroInnerWidth, heroWidth)
        : Math.round(heroWalkX);
      return {
        enabled: enabled,
        walkEnabled: walkEnabled,
        autoRoam: walkEnabled,
        placement: placement,
        detached: detached,
        dragging: !!(roamDragging || pressMode === 'roam-drag'),
        dragRow: dragWalkRow,
        mode: inTimedParade ? 'parade' : mode,
        row: inTimedParade ? roamRow : row,
        frame: inTimedParade ? roamFrame : frame,
        walkX: walkX === null ? 0 : Math.round(walkX),
        heroWalkX: curHeroWalkX,
        heroWidth: heroWidth,
        heroHeight: heroHeight,
        heroSlotWidth: heroSlotWidth,
        heroInnerWidth: heroInnerWidth,
        heroSlotHeight: heroSlotHeight,
        canvasActive: canvasActive,
        bubbleText: bubbleText,
        timerActive: timerId !== null,
        visible: hostVisible,
        celebrating: celebrating,
        jumpOffset: Math.round((inTimedParade ? roamJumpOffset : jumpOffset) * 100) / 100,
        paradeActive: paradeActive,
        paradePhase: paradePhase,
        roamerX: (paradeActive || detached) ? Math.round(roamerX) : 0,
        roamerY: (paradeActive || detached) ? Math.round(roamerY) : 0,
        roamScaleIndex: roamScaleIndex,
        roamScale: dim.scale,
        roamerWidth: dim.w,
        roamerHeight: dim.h,
        letterOpen: letterOpen,
        lettersCollected: collectedLetters.length,
        totalLetters: LETTERS.length,
        sessionSubmits: sessionSubmits,
        lastEasterEgg: lastEasterEgg
      };
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      stopTimer();
      unbindGlobalListeners();
      resetAllDragState();
      closeMenu();
      closeLetter();
      detached = false;
      endParade(true);
      clearAllParticles();
      hideBubble();
      clearPetSlotInlineSizing();
      if (petSlot) petSlot.classList.add('is-empty');
      card.classList.remove('uh-violet-collapsed');
      if (typeof stage.remove === 'function') stage.remove();
      else if (stage.parentElement && typeof stage.parentElement.removeChild === 'function') stage.parentElement.removeChild(stage);
      if (typeof roamLayer.remove === 'function') roamLayer.remove();
      else if (roamLayer.parentElement && typeof roamLayer.parentElement.removeChild === 'function') roamLayer.parentElement.removeChild(roamLayer);
      if (typeof letterCard.remove === 'function') letterCard.remove();
      else if (letterCard.parentElement && typeof letterCard.parentElement.removeChild === 'function') letterCard.parentElement.removeChild(letterCard);
      if (typeof menu.remove === 'function') menu.remove();
      else if (menu.parentElement && typeof menu.parentElement.removeChild === 'function') menu.parentElement.removeChild(menu);
      if (styleEl && typeof styleEl.remove === 'function') styleEl.remove();
    }

    // 初始化应用状态
    if (enabled) {
      bindGlobalListeners();
      syncLayout();
      if (hostVisible) {
        startTimer();
      }
    } else {
      if (petSlot) petSlot.classList.add('is-empty');
      mountStageInto(petSlot || shadow);
      stage.style.display = 'none';
      card.classList.remove('uh-violet-collapsed');
    }

    return {
      isEnabled: function () { return enabled; },
      setEnabled: setEnabled,
      isWalkEnabled: function () { return walkEnabled; },
      setWalkEnabled: setWalkEnabled,
      syncLayout: syncLayout,
      setRunning: setRunning,
      celebrate: celebrate,
      reactModeSwitch: reactModeSwitch,
      reactThemeToggle: reactThemeToggle,
      startParade: startParade,
      recallFromParade: recallFromParade,
      detachToPage: detachToPage,
      attachToPanel: attachToPanel,
      setRoamScaleIndex: setRoamScaleIndex,
      stepRoamScale: stepRoamScale,
      resetRoamScale: resetRoamScale,
      openLetter: openLetter,
      closeLetter: closeLetter,
      resetProgress: resetProgress,
      triggerAction: triggerAction,
      setVisible: setVisible,
      getState: getState,
      getDebugState: getState,
      destroy: destroy
    };
  }

  const rootGlobal = typeof globalThis !== 'undefined' ? globalThis : window;
  rootGlobal.__createUnipusVioletPet = createUnipusVioletPet;
})();
