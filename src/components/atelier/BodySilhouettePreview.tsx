import { t } from '@/i18n'
import { computeBmiSummary, type UserProfile } from '@/lib/garmentMeta'

const SKIN_FILL: Record<string, string> = {
  冷白: '#F4E3DA',
  自然中性: '#E9D2C2',
  暖黄: '#E1C2A6',
  小麦: '#C99E7B',
}

export function BodySilhouettePreview({ profile }: { profile: UserProfile }) {
  const height = profile.heightCm ?? 165
  const weight = profile.weightKg ?? 54
  const bmiInfo = computeBmiSummary(height, weight)
  const bmi = bmiInfo?.bmi ?? 19.8

  // Normalize mass factor around BMI 20.5 (range ~0.78 slim to ~1.35 curvy/full)
  const massFactor = Math.max(0.76, Math.min(1.38, 1 + (bmi - 20.5) * 0.036))

  let shoulderMult = 1
  let waistMult = 1
  let hipMult = 1

  if (profile.bodyType === '梨形') {
    shoulderMult *= 0.93
    waistMult *= 0.94
    hipMult *= 1.15
  } else if (profile.bodyType === '沙漏') {
    shoulderMult *= 1.03
    waistMult *= 0.84
    hipMult *= 1.10
  } else if (profile.bodyType === '苹果') {
    shoulderMult *= 1.04
    waistMult *= 1.16
    hipMult *= 0.98
  } else if (profile.bodyType === 'H型') {
    shoulderMult *= 1.0
    waistMult *= 1.08
    hipMult *= 0.96
  } else if (profile.bodyType === '倒三角') {
    shoulderMult *= 1.13
    waistMult *= 0.95
    hipMult *= 0.90
  } else if (profile.bodyType === '偏瘦') {
    shoulderMult *= 0.90
    waistMult *= 0.88
    hipMult *= 0.90
  } else if (profile.bodyType === '微胖') {
    shoulderMult *= 1.06
    waistMult *= 1.12
    hipMult *= 1.12
  }

  if (profile.shoulderWidth === '窄肩') shoulderMult *= 0.91
  else if (profile.shoulderWidth === '宽肩') shoulderMult *= 1.10

  if (profile.waistCurve === '平直') waistMult *= 1.07
  else if (profile.waistCurve === '丰满曲线') {
    waistMult *= 0.90
    hipMult *= 1.08
  }

  if (profile.gender === '男') {
    shoulderMult *= 1.12
    waistMult *= 1.06
    hipMult *= 0.92
  }

  const cx = 72
  const halfShoulder = Math.max(17, Math.min(34, 23 * massFactor * shoulderMult))
  const halfWaist = Math.max(11, Math.min(31, 15.5 * massFactor * waistMult))
  const halfHip = Math.max(16, Math.min(37, 23 * massFactor * hipMult))
  const thighHalf = halfHip * 0.48
  const calfHalf = Math.max(4.5, thighHalf * 0.62)

  // Height & leg ratio vertical layout inside 144x224 viewBox
  const heightScale = Math.max(0.88, Math.min(1.06, 0.96 + (height - 165) * 0.003))
  const legOffset = profile.legRatio === '修长' ? -7 : profile.legRatio === '五五分' ? 7 : 0
  const footY = 204
  const hipY = 112 + legOffset
  const waistY = 86 + legOffset * 0.4
  const shoulderY = 54
  const headY = 28

  const skinColor = SKIN_FILL[profile.skinTone ?? '自然中性'] ?? SKIN_FILL.自然中性

  const torsoPath = [
    `M ${cx - halfShoulder} ${shoulderY}`,
    `C ${cx - halfShoulder - 3} ${(shoulderY + waistY) / 2}, ${cx - halfWaist - 2} ${waistY - 8}, ${cx - halfWaist} ${waistY}`,
    `C ${cx - halfWaist - 2} ${(waistY + hipY) / 2}, ${cx - halfHip - 2} ${hipY - 8}, ${cx - halfHip} ${hipY}`,
    `L ${cx - halfHip * 0.9} ${hipY + 14}`,
    `L ${cx - calfHalf * 1.4 - 4} ${footY}`,
    `L ${cx - 4} ${footY}`,
    `L ${cx - 2} ${hipY + 18}`,
    `L ${cx + 2} ${hipY + 18}`,
    `L ${cx + 4} ${footY}`,
    `L ${cx + calfHalf * 1.4 + 4} ${footY}`,
    `L ${cx + halfHip * 0.9} ${hipY + 14}`,
    `L ${cx + halfHip} ${hipY}`,
    `C ${cx + halfHip + 2} ${hipY - 8}, ${cx + halfWaist + 2} ${(waistY + hipY) / 2}, ${cx + halfWaist} ${waistY}`,
    `C ${cx + halfWaist + 2} ${waistY - 8}, ${cx + halfShoulder + 3} ${(shoulderY + waistY) / 2}, ${cx + halfShoulder} ${shoulderY}`,
    'Z',
  ].join(' ')

  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--bg-stone)] p-3 text-center">
      <svg
        viewBox="0 0 144 224"
        className="h-44 w-32 transition-all duration-200"
        style={{ transform: `scaleY(${heightScale})`, transformOrigin: 'bottom center' }}
        aria-label={t('身材轮廓实时预览')}
      >
        {/* Subtle floor shadow */}
        <ellipse cx={cx} cy={footY + 4} rx={halfHip * 0.95} ry={5} fill="rgba(40,36,30,0.09)" />
        {/* Neck */}
        <rect x={cx - 6} y={headY + 10} width={12} height={15} rx={5} fill={skinColor} />
        {/* Head */}
        <ellipse cx={cx} cy={headY} rx={12} ry={14.5} fill={skinColor} />
        {/* Arms */}
        <path
          d={`M ${cx - halfShoulder} ${shoulderY + 2} Q ${cx - halfShoulder - 8} ${waistY + 4} ${cx - halfHip - 4} ${hipY + 14}`}
          stroke={skinColor}
          strokeWidth={Math.max(5.5, 7 * massFactor)}
          strokeLinecap="round"
          fill="none"
        />
        <path
          d={`M ${cx + halfShoulder} ${shoulderY + 2} Q ${cx + halfShoulder + 8} ${waistY + 4} ${cx + halfHip + 4} ${hipY + 14}`}
          stroke={skinColor}
          strokeWidth={Math.max(5.5, 7 * massFactor)}
          strokeLinecap="round"
          fill="none"
        />
        {/* Fitted studio bodysuit silhouette */}
        <path d={torsoPath} fill="var(--border-strong)" stroke="var(--ink-3)" strokeWidth="1.2" />
        {/* Waistline guideline */}
        <line
          x1={cx - halfWaist}
          y1={waistY}
          x2={cx + halfWaist}
          y2={waistY}
          stroke="var(--ink-2)"
          strokeDasharray="2 2"
          strokeWidth="1"
        />
      </svg>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
        <strong className="text-[var(--ink-primary)]">
          {height}cm · {weight}kg
        </strong>
        {bmiInfo && (
          <span className="meta-tag-pill">
            BMI {bmiInfo.bmi} · {bmiInfo.label}
          </span>
        )}
      </div>
    </div>
  )
}
