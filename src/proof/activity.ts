export type ActivityKind = 'system' | 'switch' | 'check' | 'sign' | 'error';

export interface ActivityEntry {
  id: number;
  kind: ActivityKind;
  text: string;
  at: string;
}
