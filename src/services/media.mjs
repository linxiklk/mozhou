/**
 * 流媒体预留位。
 * 当前只返回展示位定义和空内容流；后续接入时会沿用同样的 kind / status / playback 结构。
 */
export const MEDIA_PAYLOAD = Object.freeze({
  notice: '视频与音频频道正在筹备中。这里先预留展示位与数据结构，后续可接入新书预告片、作者访谈、有声书、短视频解说和直播回放。',
  supportedKinds: ['video', 'audio', 'live'],
  slots: [
    {
      id: 'trailers',
      kind: 'video',
      title: '新书预告片',
      subtitle: '60 秒竖屏预告 / 横屏短片',
      description: '为签约作品和新书发布预留的预告片展示位，支持横屏与竖屏封面。',
      status: 'reserved',
      plannedFormats: ['mp4', 'webm', 'hls'],
      accent: '#b4502f',
    },
    {
      id: 'audio',
      kind: 'audio',
      title: '有声书与作者访谈',
      subtitle: '播客、访谈、章节伴读',
      description: '可接入有声书试听、作者访谈和播客节目，与书籍详情页互相跳转。',
      status: 'reserved',
      plannedFormats: ['mp3', 'm4a'],
      accent: '#2b7773',
    },
    {
      id: 'shorts',
      kind: 'video',
      title: '短视频解说',
      subtitle: '书荒推荐、角色混剪、名场面',
      description: '面向社区创作者的竖屏短视频位，按书籍或标签聚合。',
      status: 'reserved',
      plannedFormats: ['mp4', 'webm'],
      accent: '#835a2b',
    },
    {
      id: 'live',
      kind: 'live',
      title: '直播与作者连麦',
      subtitle: '新书发布、读者见面会',
      description: '预留直播预告、回放和弹幕互动位，具体能力将在媒体中心开放时启用。',
      status: 'reserved',
      plannedFormats: ['hls'],
      accent: '#5f4b8b',
    },
  ],
  items: [],
});
