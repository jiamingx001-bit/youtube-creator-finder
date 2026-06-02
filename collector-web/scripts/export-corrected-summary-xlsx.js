const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const outputDir = path.join(__dirname, "..", "tmp");
const baseName = "video-comment-summary-cBYK2QIZnpQ";
const outputPath = path.join(outputDir, `${baseName}.xlsx`);
const correctedPath = path.join(outputDir, `${baseName}-corrected.xlsx`);

const data = {
  video_url: "https://www.youtube.com/watch?v=cBYK2QIZnpQ",
  title: "Galaxy S26 Ultra vs iPhone 17 Pro Max - 1 Month Later",
  channel: "Nick Ackerman",
  video_summary: `视频主要是博主实测一个月后，对 Galaxy S26 Ultra 和 iPhone 17 Pro Max 的长期体验对比，结论是：两台都很强，但他个人更偏向 iPhone 17 Pro Max，因为升级幅度更「有感觉」，而 S26 Ultra 更像是 S25 Ultra 的小改款。

外观与手感
两台都是铝合金大屏旗舰，尺寸偏大，上手像「小平板」。

S26 Ultra 更轻，日常握持更舒服，但背面独立镜头设计导致放桌上会晃；17 Pro Max 较重，更有厚实的高级感，背面平台式镜头几乎不晃。

屏幕与日常体验
S26 Ultra：默认 1080p 以省电，可手动开 QHD+，屏幕观感很亮很艳，One UI 8.5 图标像 3D 贴纸，支持隐私显示（防旁人偷看），并有更丰富的分屏、悬浮窗、多任务配合 S Pen，生产力更强。

缺点是 PWM 对部分人眼睛不太友好，长时间高亮可能会轻微眼疲劳。

17 Pro Max：屏幕没有那么「炸裂」但观感均衡、舒服，对眼睛更友好；户外峰值亮度甚至比三星还高，开箱即很锐利不太用调校。

动态岛在视频和游戏里会占一点画面，让博主有时会想念三星的打孔屏。

性能、流畅度与解锁
性能上，两台都非常快，但他觉得 S26 Ultra 的系统稳定性更好、少卡顿，日常操作更「干脆利落」，多窗口、多任务表现很强，游戏时散热和温度控制优秀，机身保持较凉爽。

iOS 26 动画更柔顺、质感更强，但打开应用体感更慢一点，节奏偏「慢而稳」。

解锁方面，他更喜欢 iPhone 的 Face ID，免按手指更方便、在暗光也稳定；S26 Ultra 既有面部解锁又有屏下指纹，科技感强、速度快，但手指太油或没按准会偶尔误识。

相机与影像
S26 Ultra：增加了水平锁定、防抖和内置 LUT（电影风格调色），直接在手机上拍出更电影感的视频，对爱折腾视频的人很友好。

静态照片相比前代没「质变」，远距长焦画质仍有噪点，整体属于「稳妥升级」，成片偏干净、不过度锐化，脸部瑕疵不那么明显，适合喜欢柔和、干净画面的用户。

17 Pro Max：他特别满意前置超广角自拍镜头，社交场景更方便；照片和视频风格更真实、锐利、偏暖，对细节几乎「一网打尽」，尤其上传社交平台时观感非常好，是他心中更适合普通用户的「傻瓜相机」。

续航、充电与生态
续航：S26 Ultra 电池大、续航比 S25 Ultra 有提升，普通用法也能撑两天，但在他这种重度用户手里，还是明显不如 17 Pro Max；17 Pro Max 在他手里可以做到「货真价实两天机」，待机时间也更强。

充电：S26 Ultra 充电速度更快，但整体续航依然略落后 iPhone。

系统与生态：

三星有更丰富的功能（分屏、浮窗、S Pen 等），可玩性和生产力更强，安卓+Windows+Galaxy 的组合也能组成生态，但设备之间的一致性、版本同步度一般。

苹果虽然功能不如三星花哨，但 iPhone + Apple Watch + iPad + Mac 之间的体验高度统一，像同一套系统的不同「形态」，生态黏性更强。他认为 iOS 阵营在整体生态上仍略胜一筹。

软件寿命：S26 Ultra 有 7 年系统支持承诺，iPhone 官方不写死年限，但历史表现一向是长期更新，两台都属于长寿命机型。

AI 与最终结论
AI：两台都有本地 AI 功能以及通过聊天机器人实现的 AI 应用，例如音频消除、文字改写等；他认为三星这边的 AI（如 Galaxy AI + Gemini）目前比 Apple Intelligence 更成熟一些，但对他选机影响并不大，因为很多 AI 用法跨平台都能用。

最终选择：

他个人更偏向 iPhone 17 Pro Max，原因是与 16 Pro Max 相比，17 Pro Max 在设计、三颗 48MP 摄像头、续航、散热、配色上升级幅度明显，让他更有「换机值得」的感觉。

S26 Ultra 则更像 S25 Ultra 的「Plus 小改款」，主要是隐私显示、电池和处理等方面的小升级，整体依旧是目前最强、功能最全的安卓机之一，但「惊喜感」不如 iPhone 这一代。

他总结：如果你对苹果有点腻了，可以放心选 S26 Ultra；如果你厌倦安卓，可以直接上 17 Pro Max，今年无论选哪台都不会「踩坑」`,
  comment_summary:
    "评论区整体气氛偏理性、友好，很多人都是双持或都用过两家旗舰，在设计好看程度、电池、相机、AI 功能和系统稳定性上分享自己长期体验，同时也在讨论博主是否偏向某一方，但主流观点认为这期对比算比较公正。",
  comment_topics:
    "外观和手感：不少人说 S26 Ultra 单看比 S25 Ultra 难看，但和 iPhone 17 Pro Max 放一起又觉得很帅，还有人强调 iPhone 更厚重、S26 更轻。 | 品牌立场与公正性：有三星“粉丝”表明自己偏爱 Galaxy，但依然觉得视频对双方都很公平，也有人吐槽一些观众指责博主不专业其实没看过他其他视频。 | 信号与调制解调器：有人专门提到 S26 Ultra 蜂窝基带更好，用过 17 Pro Max 因为通话断断续续直接退货。 | 系统与功能：多条长评认为 One UI 8.5 比 iOS 26 更稳定、功能和自定义更丰富，AI、分屏等体验明显偏向三星，但 iOS 生态、简单好用仍然有黏性。 | 电池与续航：多位用户反馈 17 Pro Max 待机和整体续航更强，不过也有 S26 用户说从 S25 换到 S26 后电池和隐私屏都有进步。 | 相机与日常体验：有人分享从老 Galaxy 到 15/17 Pro Max 再到 S25/S26 的换机史，普遍认同两边相机都很强，差异更多是风格和社交媒体表现；也有人单纯夸本期对比“最佳评测之一”。 | 使用场景细节：有人调侃“从没见过有人把手机平放在桌上打字”，反驳视频里关于 S26 放桌上会晃的问题，还有人讨论按钮设计、主屏布局等更偏“极客”的体验。",
  audience_questions:
    "问大家“Galaxy 对比 iPhone 你们更喜欢哪边”的开放式问题，引发了大量站队和双持用户的长评论。 | 有人希望博主做 S 系列 A 系列的视频（尤其是 A 系列用户），以及折叠屏对比（folds compare）。 | 有观众提问能否做一个 48 小时待机测试，对比两台手机在 Wi‑Fi 或 5G 下的纯待机表现。 | 个别用户询问视频里 iPhone 的壁纸从哪里下载。",
  creator_replies:
    "从当前抓取到的内容看，只能看到“1 条回复”“8 条回复”等结构提示，但页面并未展开具体回复内容，无法明确识别哪些是作者本人 Nick 的直接回复，因此暂时看不出创作者是否在评论区逐一互动。"
};

function buildRows(record) {
  return Object.entries(record).map(([field, content]) => ({ field, content }));
}

function writeWorkbook(targetPath, rows) {
  const ws = XLSX.utils.json_to_sheet(rows, { header: ["field", "content"] });
  ws["!cols"] = [{ wch: 24 }, { wch: 180 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "summary");
  XLSX.writeFile(wb, targetPath);
}

function verifyWorkbook(targetPath, expected) {
  const wb = XLSX.readFile(targetPath);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: "" });
  const actual = Object.fromEntries(rows.map((row) => [row.field, row.content]));
  const mismatches = Object.keys(expected).filter((key) => actual[key] !== expected[key]);

  if (mismatches.length) {
    throw new Error(`Workbook verification failed: ${mismatches.join(", ")}`);
  }

  return {
    rowCount: rows.length,
    videoSummaryLength: actual.video_summary.length,
    commentSummaryLength: actual.comment_summary.length
  };
}

fs.mkdirSync(outputDir, { recursive: true });
const rows = buildRows(data);
writeWorkbook(outputPath, rows);
writeWorkbook(correctedPath, rows);
const verification = verifyWorkbook(correctedPath, data);

console.log(
  JSON.stringify(
    {
      ok: true,
      outputPath,
      correctedPath,
      verification
    },
    null,
    2
  )
);
