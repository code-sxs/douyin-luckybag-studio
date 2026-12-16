import type { GlobalThemeOverrides } from 'naive-ui'

/**
 * Naive UI 主题映射：把 tokens.css 的语义色转成组件库可用的变量。
 * 目的：组件库默认样式与自定义卡片/布局使用同一套色值，避免出现两种灰。
 */
export function buildThemeOverrides(dark: boolean, accent: string): GlobalThemeOverrides {
  if (dark) {
    return {
      common: {
        primaryColor: accent,
        primaryColorHover: lighten(accent, 12),
        primaryColorPressed: lighten(accent, -8),
        primaryColorSuppl: accent,
        successColor: '#22c55e',
        warningColor: '#f59e0b',
        errorColor: '#ef4444',
        infoColor: '#22d3ee',
        textColorBase: '#eef1f8',
        textColor1: '#eef1f8',
        textColor2: '#a8b0c2',
        textColor3: '#6f7789',
        bodyColor: '#0b0d13',
        cardColor: '#12151e',
        modalColor: '#141821',
        popoverColor: '#171b26',
        tableColor: '#12151e',
        tableHeaderColor: '#171b26',
        inputColor: '#171b26',
        actionColor: '#171b26',
        borderColor: '#232836',
        dividerColor: '#232836',
        hoverColor: '#1e2330',
        borderRadius: '10px',
        borderRadiusSmall: '8px',
        fontSize: '13px',
        fontSizeMedium: '13px',
        heightMedium: '34px',
        heightSmall: '28px',
      },
      Card: { color: '#12151e', borderColor: '#232836' },
      Button: { textColorPrimary: '#ffffff', fontWeight: '500' },
      Input: { color: '#171b26' },
      DataTable: { thColor: '#171b26', tdColor: '#12151e', tdColorHover: '#1a1f2b', borderColor: '#232836' },
      Tag: { borderRadius: '6px' },
      Menu: { itemColorActive: 'rgba(99,102,241,0.16)', itemTextColorActive: '#eef1f8' },
    }
  }
  return {
    common: {
      primaryColor: accent,
      primaryColorHover: lighten(accent, 10),
      primaryColorPressed: lighten(accent, -8),
      primaryColorSuppl: accent,
      successColor: '#16a34a',
      warningColor: '#d97706',
      errorColor: '#dc2626',
      infoColor: '#0891b2',
      textColorBase: '#161a23',
      textColor1: '#161a23',
      textColor2: '#5a6379',
      textColor3: '#8d95a8',
      bodyColor: '#f4f6fb',
      cardColor: '#ffffff',
      modalColor: '#ffffff',
      popoverColor: '#ffffff',
      tableColor: '#ffffff',
      tableHeaderColor: '#f8f9fd',
      inputColor: '#ffffff',
      actionColor: '#f8f9fd',
      borderColor: '#e3e7f0',
      dividerColor: '#e3e7f0',
      hoverColor: '#eef1f8',
      borderRadius: '10px',
      borderRadiusSmall: '8px',
      fontSize: '13px',
      fontSizeMedium: '13px',
      heightMedium: '34px',
      heightSmall: '28px',
    },
    Card: { color: '#ffffff', borderColor: '#e3e7f0' },
    Button: { textColorPrimary: '#ffffff', fontWeight: '500' },
    DataTable: { thColor: '#f8f9fd', tdColor: '#ffffff', tdColorHover: '#f4f6fb', borderColor: '#e3e7f0' },
    Tag: { borderRadius: '6px' },
    Menu: { itemColorActive: 'rgba(79,70,229,0.1)', itemTextColorActive: '#161a23' },
  }
}

/** 简易明暗调整：只处理 #rrggbb */
function lighten(hex: string, percent: number): string {
  const m = hex.replace('#', '').match(/.{2}/g)
  if (!m || m.length < 3) return hex
  const rgb = m.map((h) => parseInt(h, 16))
  const out = rgb.map((c) => {
    const target = percent > 0 ? 255 : 0
    const ratio = Math.abs(percent) / 100
    return Math.round(c + (target - c) * ratio)
  })
  return `#${out.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}
