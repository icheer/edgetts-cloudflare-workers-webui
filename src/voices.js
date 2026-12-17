// 网页和 Worker 共用的预置目录。能力参考微软语言支持表，实际可用性由用户按需检测。
// https://learn.microsoft.com/azure/ai-services/speech-service/language-support?tabs=tts
function voiceEntry(id, label, gender, alias = '', styles = '', roles = '') {
  return {
    id, name: label.split('（')[0], label, locale: id.slice(0, id.lastIndexOf('-')), gender,
    aliases: alias ? [alias] : [], styles: styles ? styles.split(' ') : [], roles: roles ? roles.split(' ') : []
  };
}

const catalog = [
  voiceEntry('zh-CN-XiaoxiaoNeural', '晓晓（多风格 · 最热门）', 'Female', 'coral', 'affectionate angry assistant calm chat chat-casual cheerful customerservice disgruntled excited fearful friendly gentle lyrical newscast poetry-reading sad serious sorry whispering'),
  voiceEntry('zh-CN-XiaoyiNeural', '晓伊（活泼）', 'Female', 'nova', 'affectionate angry cheerful disgruntled embarrassed fearful gentle sad serious'),
  voiceEntry('zh-CN-XiaochenNeural', '晓辰（开朗）', 'Female', '', 'livecommercial'),
  voiceEntry('zh-CN-XiaohanNeural', '晓涵（轻松）', 'Female', 'ballad', 'affectionate angry calm cheerful disgruntled embarrassed fearful gentle sad serious'),
  voiceEntry('zh-CN-XiaorouNeural', '晓柔（温柔）', 'Female'),
  voiceEntry('zh-CN-XiaoyanNeural', '晓颜（专业）', 'Female', 'marin'),
  voiceEntry('zh-CN-XiaoqiuNeural', '晓秋（沉稳）', 'Female', 'cedar'),
  voiceEntry('zh-CN-XiaozhenNeural', '晓甄（激情）', 'Female', '', 'angry cheerful disgruntled fearful sad serious'),
  voiceEntry('zh-CN-XiaomengNeural', '晓梦（甜美清新）', 'Female', '', 'chat'),
  voiceEntry('zh-CN-XiaomoNeural', '晓墨（多变表现力）', 'Female', 'verse', 'affectionate angry calm cheerful depressed disgruntled embarrassed envious fearful gentle sad serious', 'Boy Girl OlderAdultFemale OlderAdultMale SeniorFemale SeniorMale YoungAdultFemale YoungAdultMale'),
  voiceEntry('zh-CN-XiaoruiNeural', '晓睿（年长）', 'Female', 'shimmer', 'angry calm fearful sad'),
  voiceEntry('zh-CN-XiaoshuangNeural', '晓双（儿童）', 'Female', '', 'chat'),
  voiceEntry('zh-CN-XiaoyouNeural', '晓悠（儿童）', 'Female'),
  voiceEntry('zh-CN-XiaoxuanNeural', '晓萱', 'Female', 'sage'),
  voiceEntry('zh-CN-YunyangNeural', '云扬（专业 · 最热门）', 'Male', 'alloy', 'customerservice narration-professional newscast-casual'),
  voiceEntry('zh-CN-YunxiNeural', '云希（阳光）', 'Male', 'ash', 'angry assistant chat cheerful depressed disgruntled embarrassed fearful narration-relaxed newscast sad serious', 'Boy Narrator YoungAdultMale'),
  voiceEntry('zh-CN-YunjianNeural', '云健（激情）', 'Male', 'fable', 'angry cheerful depressed disgruntled documentary-narration narration-relaxed sad serious sports-commentary sports-commentary-excited'),
  voiceEntry('zh-CN-YunjieNeural', '云杰（自然随性）', 'Male'),
  voiceEntry('zh-CN-YunfengNeural', '云枫（沉稳磁性）', 'Male', '', 'angry cheerful depressed disgruntled fearful sad serious'),
  voiceEntry('zh-CN-YunhaoNeural', '云皓（阳光活力）', 'Male', '', 'advertisement-upbeat'),
  voiceEntry('zh-CN-YunzeNeural', '云泽（浑厚）', 'Male', 'onyx', 'angry calm cheerful depressed disgruntled documentary-narration fearful sad serious', 'OlderAdultMale SeniorMale'),
  voiceEntry('zh-CN-YunyeNeural', '云野（豪迈粗犷）', 'Male', '', 'angry calm cheerful disgruntled embarrassed fearful sad serious', 'Boy Girl OlderAdultFemale OlderAdultMale SeniorFemale SeniorMale YoungAdultFemale YoungAdultMale'),
  voiceEntry('zh-CN-YunxiaNeural', '云夏（儿童）', 'Male', '', 'angry calm cheerful fearful sad'),

  voiceEntry('zh-CN-liaoning-XiaobeiNeural', '晓北（辽宁 · 女）', 'Female', 'echo'),
  voiceEntry('zh-CN-liaoning-YunbiaoNeural', '云彪（辽宁 · 男）', 'Male'),

  voiceEntry('zh-CN-shaanxi-XiaoniNeural', '晓妮（陕西 · 女）', 'Female'),

  voiceEntry('zh-CN-henan-YundengNeural', '云登（河南 · 男）', 'Male'),

  voiceEntry('zh-CN-shandong-YunxiangNeural', '云翔（山东 · 男）', 'Male'),

  voiceEntry('zh-CN-sichuan-YunxiNeural', '云希（四川 · 男）', 'Male'),

  voiceEntry('zh-CN-guangxi-YunqiNeural', '云琦（广西 · 男）', 'Male'),

  voiceEntry('zh-TW-HsiaoChenNeural', '曉臻（女）', 'Female'),
  voiceEntry('zh-TW-HsiaoYuNeural', '曉雨（女）', 'Female'),
  voiceEntry('zh-TW-YunJheNeural', '雲哲（男）', 'Male'),

  voiceEntry('zh-HK-HiuMaanNeural', '曉曼（女）', 'Female'),
  voiceEntry('zh-HK-HiuGaaiNeural', '曉佳（女）', 'Female'),
  voiceEntry('zh-HK-WanLungNeural', '雲龍（男）', 'Male'),

  voiceEntry('en-US-JennyNeural', 'Jenny（最热门）', 'Female', '', 'angry assistant chat cheerful customerservice excited friendly hopeful newscast sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-AriaNeural', 'Aria', 'Female', '', 'angry chat cheerful customerservice empathetic excited friendly hopeful narration-professional newscast-casual newscast-formal sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-MichelleNeural', 'Michelle', 'Female'),
  voiceEntry('en-US-MonicaNeural', 'Monica', 'Female'),
  voiceEntry('en-US-NancyNeural', 'Nancy', 'Female', '', 'angry cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-SaraNeural', 'Sara', 'Female', '', 'angry cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-AmberNeural', 'Amber', 'Female'),
  voiceEntry('en-US-AshleyNeural', 'Ashley', 'Female'),
  voiceEntry('en-US-CoraNeural', 'Cora', 'Female'),
  voiceEntry('en-US-ElizabethNeural', 'Elizabeth', 'Female'),
  voiceEntry('en-US-JaneNeural', 'Jane', 'Female', '', 'angry cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-AnaNeural', 'Ana（儿童）', 'Female'),
  voiceEntry('en-US-GuyNeural', 'Guy（最热门）', 'Male', '', 'angry cheerful excited friendly hopeful newscast sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-DavisNeural', 'Davis', 'Male', '', 'angry chat cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-ChristopherNeural', 'Christopher', 'Male'),
  voiceEntry('en-US-EricNeural', 'Eric', 'Male'),
  voiceEntry('en-US-RogerNeural', 'Roger', 'Male'),
  voiceEntry('en-US-SteffanNeural', 'Steffan', 'Male'),
  voiceEntry('en-US-BrandonNeural', 'Brandon', 'Male'),
  voiceEntry('en-US-JasonNeural', 'Jason', 'Male', '', 'angry cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-TonyNeural', 'Tony', 'Male', '', 'angry cheerful excited friendly hopeful sad shouting terrified unfriendly whispering'),
  voiceEntry('en-US-JacobNeural', 'Jacob', 'Male'),
];

const OPENAI_VOICE_MAP = Object.fromEntries(
  catalog.flatMap(v => v.aliases.map(alias => [alias, v.id])).sort(([a], [b]) => a.localeCompare(b))
);
