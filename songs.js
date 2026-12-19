// 華語金曲歌單（約 1996–2010 年代）
// aliases：在 iTunes 上歌手名稱可能出現的寫法，用來比對
// on：開房時預設是否勾選
// 想加歌：在 songs 陣列加歌名，重啟伺服器就會自動去找試聽片段
module.exports = [
  { on: true,  artist: '張惠妹', aliases: ['張惠妹', 'A-Mei', 'aMEI', 'A-mei'], songs: ['聽海', '姊妹', '我可以抱你嗎', '記得', '剪愛', '原來你什麼都不要', '解脫', '人質', '一想到你呀', '掉了', '如果你也聽說'] },
  { on: true,  artist: '蔡依林', aliases: ['蔡依林', 'Jolin', 'JOLIN'], songs: ['倒帶', '說愛你', '日不落', '舞孃', '看我72變', '愛情36計', '布拉格廣場', '我知道你很難過', '騎士精神', '假面的告白', '野蠻遊戲', '海盜'] },
  { on: true,  artist: '周杰倫', aliases: ['周杰倫', 'Jay Chou'], songs: ['七里香', '晴天', '簡單愛', '稻香', '青花瓷', '夜曲', '東風破', '安靜', '星晴', '龍捲風', '雙截棍', '擱淺', '楓', '可愛女人'] },
  { on: true,  artist: '孫燕姿', aliases: ['孫燕姿', 'Stefanie Sun'], songs: ['遇見', '天黑黑', '綠光', '我懷念的', '開始懂了', '逆光', '我不難過', '雨天', '永遠都會在', '我也很想他'] },
  { on: true,  artist: '王力宏', aliases: ['王力宏', 'Leehom', 'Wang Leehom'], songs: ['唯一', '大城小愛', '心中的日月', '你不知道的事', '落葉歸根', '改變自己', '花田錯', '需要人陪', '蓋世英雄', '在梅邊'] },
  { on: true,  artist: '陶喆', aliases: ['陶喆', 'David Tao'], songs: ['愛很簡單', '普通朋友', '找自己', '小鎮姑娘', '就是愛你', '寂寞的季節', '流沙', '黑色柳丁', '飛機場的10:30'] },
  { on: true,  artist: '梁靜茹', aliases: ['梁靜茹', 'Fish Leong'], songs: ['勇氣', '分手快樂', '寧夏', '暖暖', '會呼吸的痛', '情歌', '可惜不是你', '崇拜', '燕尾蝶', '問'] },
  { on: true,  artist: 'S.H.E', aliases: ['S.H.E'], songs: ['Super Star', '戀人未滿', '不想長大', '中國話', '波斯貓', '半糖主義', '美麗新世界', '熱帶雨林', '星光', '他還是不懂'] },
  { on: true,  artist: '五月天', aliases: ['五月天', 'Mayday'], songs: ['擁抱', '溫柔', '倔強', '知足', '突然好想你', '戀愛ing', '憨人', '天使', '私奔到月球', '志明與春嬌', '你不是真正的快樂'] },
  { on: true,  artist: '林俊傑', aliases: ['林俊傑', 'JJ Lin'], songs: ['江南', '小酒窩', '她說', '曹操', '背對背擁抱', '一千年以後', '美人魚', '被風吹過的夏天', '只對你有感覺', '殺手'] },
  { on: true,  artist: '蕭亞軒', aliases: ['蕭亞軒', 'Elva'], songs: ['類似愛情', '一個人的精彩', '愛的主打歌', '最熟悉的陌生人', '表白', '突然想愛你', '愛是個壞東西'] },
  { on: true,  artist: '劉若英', aliases: ['劉若英', 'Rene Liu'], songs: ['後來', '很愛很愛你', '為愛癡狂', '一輩子的孤單', '原來你也在這裡', '成全'] },
  { on: true,  artist: '楊丞琳', aliases: ['楊丞琳', 'Rainie'], songs: ['曖昧', '雨愛', '帶我走', '左邊', '仙境', '理想情人'] },
  { on: true,  artist: '張韶涵', aliases: ['張韶涵', 'Angela Chang'], songs: ['隱形的翅膀', '歐若拉', '寓言', '遺失的美好', '看得最遠的地方', '潘朵拉'] },
  { on: true,  artist: '羅志祥', aliases: ['羅志祥', 'Show Lo'], songs: ['一支獨秀', '精舞門', '搞笑', '敢不敢', '愛轉角', '撐腰'] },
  { on: true,  artist: '潘瑋柏', aliases: ['潘瑋柏', 'Will Pan'], songs: ['不得不愛', '快樂崇拜', '我的麥克風', '轉機', '高手', '反轉地球'] },
  { on: true,  artist: '光良', aliases: ['光良', 'Michael Wong'], songs: ['童話', '第一次', '約定', '如果你是我的傳說'] },
  { on: false, artist: '范瑋琪', aliases: ['范瑋琪', 'Christine Fan'], songs: ['最初的夢想', '一個像夏天一個像秋天', '那些花兒', '到不了'] },
  { on: true,  artist: 'F.I.R.', term: 'F.I.R.飛兒樂團', aliases: ['F.I.R', '飛兒'], songs: ['Lydia', '千年之戀', '我們的愛', '你的微笑', '月牙灣'] },
  { on: false, artist: '信樂團', aliases: ['信樂團', 'Shin'], songs: ['死了都要愛', '離歌', '天高地厚', '假如'] },
  { on: true,  artist: '莫文蔚', aliases: ['莫文蔚', 'Karen Mok'], songs: ['陰天', '盛夏的果實', '他不愛我', '忽然之間', '如果沒有你'] },
  { on: true,  artist: '王菲', aliases: ['王菲', 'Faye Wong'], songs: ['紅豆', '傳奇', '容易受傷的女人', '我願意', '流年', '因為愛情'] },
  { on: false, artist: '任賢齊', aliases: ['任賢齊', 'Richie'], songs: ['心太軟', '對面的女孩看過來', '傷心太平洋', '浪花一朵朵', '天涯'] },
  { on: false, artist: '庾澄慶', aliases: ['庾澄慶', 'Harlem'], songs: ['情非得已', '讓我一次愛個夠', '春泥'] },
  { on: false, artist: '陳奕迅', aliases: ['陳奕迅', 'Eason'], songs: ['十年', '好久不見', '浮誇', 'K歌之王', '紅玫瑰', '愛情轉移'] },
  { on: false, artist: '動力火車', aliases: ['動力火車', 'Power Station'], songs: ['當', '那就這樣吧', '彩虹', '忠孝東路走九遍'] },
  { on: false, artist: '張學友', aliases: ['張學友', 'Jacky Cheung'], songs: ['吻別', '她來聽我的演唱會', '一路上有你', '每天愛你多一些'] },
  { on: false, artist: '戴佩妮', aliases: ['戴佩妮', 'Penny'], songs: ['你要的愛', '怎樣', '街角的祝福', '愛瘋了'] },
];
