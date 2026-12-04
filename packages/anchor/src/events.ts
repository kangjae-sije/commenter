/** 대상 고르기 모드에서 capture 단계로 막는 이벤트(preventDefault + stopImmediatePropagation). 고르기는 click에서 정한다. */
export const PICK_BLOCK_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'click', 'dblclick', 'contextmenu'] as const

/** SDK가 최상위 window capture로 거는 이벤트(E1). 대상 고르기 목록과 한 상수에서 나온다. */
export const SHIELD_EVENTS = [...PICK_BLOCK_EVENTS, 'keydown', 'keyup', 'keypress', 'focusin', 'focusout'] as const
