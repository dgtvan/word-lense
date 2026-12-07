import type { Cooldowns, LookupOutcome, Profile, Rect } from './types';

/** Content script -> background. */
export type ContentRequest =
  | { type: 'wl:capture' }
  | {
      type: 'wl:lookup';
      requestId: number;
      captureId: string;
      selection: Rect;
      context: Rect;
      viewportWidth: number;
      /** Text the reader corrected by hand; the lookup explains this instead of what it reads. */
      text?: string;
    }
  | { type: 'wl:open-options' };

export interface CaptureResponse {
  ok: boolean;
  captureId?: string;
  error?: string;
}

/** Background -> offscreen document. */
export interface OffscreenRunRequest {
  target: 'offscreen';
  type: 'wl:run';
  requestId: number;
  tabId: number;
  /** The screenshot, or "" when it has expired and only the reader's text can be explained. */
  dataUrl: string;
  selection: Rect;
  context: Rect;
  viewportWidth: number;
  profiles: Profile[];
  cooldowns: Cooldowns;
  explainLanguage: string;
  translateLanguage: string;
  targetText?: string;
}

export interface OffscreenRunResponse {
  outcome: LookupOutcome;
  cooldowns: Cooldowns;
}

/** Offscreen -> background, relayed to the tab. */
export interface ProgressMessage {
  type: 'wl:progress';
  requestId: number;
  tabId?: number;
  text: string;
}

/** Background -> content script. */
export type TabMessage = { type: 'wl:toggle-scan' } | ProgressMessage;
