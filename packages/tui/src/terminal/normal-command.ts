export type Operator = 'd' | 'c' | 'y';

export type FindKind = 'f' | 't' | 'F' | 'T';

export type Motion =
  | { readonly kind: 'char-left' }
  | { readonly kind: 'char-right' }
  | { readonly kind: 'word-next'; readonly big: boolean }
  | { readonly kind: 'word-back'; readonly big: boolean }
  | { readonly kind: 'word-end'; readonly big: boolean }
  | { readonly kind: 'line-start' }
  | { readonly kind: 'first-nonblank' }
  | { readonly kind: 'line-end' }
  | { readonly kind: 'find'; readonly find: FindKind; readonly char: string }
  | { readonly kind: 'find-repeat'; readonly reverse: boolean };

export interface TextObject {
  readonly object: 'word' | 'WORD' | '"' | "'";
  readonly around: boolean;
}

export type OperatorTarget =
  | { readonly kind: 'motion'; readonly motion: Motion }
  | { readonly kind: 'object'; readonly textObject: TextObject }
  | { readonly kind: 'line' };

// A command a normal-mode key sequence names. `x`, `X`, `s`, `S`, `D` and `C` are the operators
// `d` and `c` with a motion, as vim defines them.
export type NormalCommand =
  | { readonly kind: 'motion'; readonly motion: Motion; readonly count: number }
  | {
      readonly kind: 'operate';
      readonly operator: Operator;
      readonly target: OperatorTarget;
      readonly count: number;
    }
  | { readonly kind: 'replace'; readonly char: string; readonly count: number }
  | { readonly kind: 'toggle-case'; readonly count: number }
  | { readonly kind: 'paste'; readonly before: boolean; readonly count: number }
  | {
      readonly kind: 'insert';
      readonly at: 'caret' | 'after' | 'start' | 'end';
      readonly count: number;
    }
  | { readonly kind: 'undo'; readonly count: number }
  | { readonly kind: 'redo'; readonly count: number }

  // a count replaces the count of the change it repeats
  | { readonly kind: 'repeat'; readonly count: number | null }
  | { readonly kind: 'clear-filter' };
