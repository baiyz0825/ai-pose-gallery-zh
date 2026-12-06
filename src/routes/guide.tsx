import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { Icon } from '@/components/atelier/Icons'
import { t, tn } from '@/i18n'

export const Route = createFileRoute('/guide')({
  staticData: { title: '使用说明与免责声明' },
  component: GuidePage,
})

function GuidePage() {
  const navigate = useNavigate()
  const [showCompliance, setShowCompliance] = useState(false)

  return (
    <section className="page-shell">
      <header className="app-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={() => void navigate({ to: '/settings' })}
            aria-label={t('返回设置')}
          >
            <Icon name="chevronLeft" size={20} />
          </button>
        </div>
        <div className="topbar-center">
          <h1 className="topbar-title">{t('使用说明与声明')}</h1>
        </div>
        <div className="topbar-right" />
      </header>

      <div className="page-inner is-narrow space-y-4">
        <div className="settings-card guide-body">
          <h3>{t('一、无头套装原图与真人 AI 试穿的区别')}</h3>
          <p>
            {t(
              '搭配台与衣橱套装默认采用零算力的无头人台模拟组合图，并自动记录温区、风格与色板元数据；仅在你主动确认消耗算力后，才会生成与你底图匹配的真人试穿成片，并同步归档至灵感画册与对应套装。',
            )}
          </p>
          <h3>{t('二、基于真实衣橱的 RAG 智能推荐')}</h3>
          <p>
            {t(
              '灵感推荐严格检索你衣橱内实际在柜的单品，结合气温、场合与穿着频次生成搭配依据，并优先唤醒超过 90 天未穿的闲置衣物。',
            )}
          </p>
          <h3>{t('三、隐私与免责说明')}</h3>
          <p>
            {t(
              '个人底图与衣橱照片仅用于你的私密穿搭管理与试穿生成，支持随时删除或归档；试穿成片用于色彩与版型参考，实际穿着效果可能受尺码与材质弹性影响。',
            )}
          </p>
        </div>

        <div className="settings-card">
          <button
            type="button"
            className="setting-row is-clickable"
            onClick={() => setShowCompliance((v) => !v)}
          >
            <div>
              <strong>{t('数据来源、版权说明与合规使用规范')}</strong>
              <small>{t('图库原作者署名、CC0 协议及 18+ 安全模式说明')}</small>
            </div>
            <Icon name="chevron" size={17} />
          </button>

          {showCompliance && (
            <div className="guide-body border-t">
              <p>
                <strong>{t('1. 仅供学习与合法艺术创作（严禁违法）：')}</strong>
                {t('本项目（含网页工作台、本地 ComfyUI 插件与工作流模板）')}
                {t('仅供个人学习、人体结构研究、插画构图参考与技术交流使用')}
                {t(
                  '。严禁使用本工具生成、制作或传播任何违反法律法规、淫秽色情、暴力违禁内容，严禁未经他人明确授权上传真实人物照片进行换脸或深伪合成（Deepfake）等侵犯他人肖像权、隐私权与名誉权的行为。',
                )}
              </p>
              <p>
                <strong>{t('2. NSFW（18+）敏感内容提示：')}</strong>
                {t(
                  '图库中包含部分成人向 3D 素体姿势（全身单人・性感系、双人缠绵）与内衣/性感穿搭参考，旨在服务绘画与动作设计练习。系统默认开启「安全模式 (SFW)」屏蔽上述分类，',
                )}
                {t('未满 18 周岁的未成年人严禁关闭安全模式或访问相关内容')}
                {t('。')}
              </p>
              <p>
                <strong>{t('• 原作者版权归属：')}</strong>
                {tn(
                  '本仓库原有姿势（{pose}、{depth}）、现实服装（{costume}）、人像（{portrait}）参考图与原始元数据源自原作者 {author} 公开站点，著作权归原作者所有。本仓库仅为中文本地化翻译整理与前端工程学习存档，不对原始图片主张任何所有权。',
                  {
                    pose: <code>ai-pose-gallery.pages.dev</code>,
                    depth: <code>ai-pose-depth-gallery.pages.dev</code>,
                    costume: <code>ai-costume-gallery.pages.dev</code>,
                    portrait: <code>ai-portrait-gallery.pages.dev</code>,
                    author: <strong>ギア（@giaaibusi）</strong>,
                  },
                )}
              </p>
              <p>
                <strong>{t('• 二次元服装来源：')}</strong>
                {tn(
                  '440 套二次元服装源自 {charadb}（标签与名称遵循 CC0，图片从原站在线加载，仅供学习与生图参考，禁止用于真人/未成年人或将原图二次分发，详见 {license}）。',
                  {
                    charadb: (
                      <a
                        className="underline"
                        href="https://charadb-2fi.pages.dev/"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        たき AI · CharaDB
                      </a>
                    ),
                    license: (
                      <a
                        className="underline"
                        href="https://github.com/taki-ttt/charadb/blob/main/LICENSE"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t('原作者说明')}
                      </a>
                    ),
                  },
                )}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
