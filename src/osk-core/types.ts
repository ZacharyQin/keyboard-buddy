export type Hand = "touch" | "left" | "right";

export interface TracePoint {
  time: number;
  x: number;
  y: number;
  seg?: number;
  mapped?: boolean;
  contact?: number;
  controller?: number;
  rawX?: number;
  rawY?: number;
}

export interface FeedbackRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FeedbackKey {
  element: HTMLElement;
  rect: FeedbackRect;
}
