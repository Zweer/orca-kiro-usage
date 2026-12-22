// Minimal typings for the part of Orca's API this plugin uses. Orca generates the full set with
// `orca plugin types`, which needs a desktop install; this keeps `tsc` working anywhere.
declare module 'orca/worker' {
  export interface OrcaWorkerApi {
    commands: {
      register(commandId: string, handler: (args: unknown) => unknown): void;
    };
    panels: {
      handle<K extends keyof import('orca').PluginRequests>(
        name: K,
        handler: (
          input: import('orca').PluginRequests[K] extends { input: infer I } ? I : undefined,
        ) =>
          | import('orca').PluginRequests[K]['output']
          | Promise<import('orca').PluginRequests[K]['output']>,
      ): void;
    };
    host: {
      call(method: 'settings.get', params: object): Promise<{ settings: Record<string, unknown> }>;
      call(method: 'secrets.get', params: { key: string }): Promise<{ value: string | null }>;
      call(method: 'secrets.set', params: { key: string; value: string }): Promise<{ ok: true }>;
      call(method: 'secrets.delete', params: { key: string }): Promise<{ ok: true }>;
      call(
        method: 'secrets.protection',
        params: object,
      ): Promise<{ status: 'os-keyring' | 'unavailable' }>;
      call(
        method: 'statusBar.update',
        params: {
          id: string;
          text?: string;
          tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
          tooltip?: string;
          visible?: boolean;
        },
      ): Promise<unknown>;
    };
    log(message: string): void;
  }
}

// The components panel API, reduced to what src/panel.tsx uses.
declare module 'orca' {
  // Filled in by src/protocol.ts.
  export interface PluginRequests {}

  type Gap = 'none' | 'xs' | 'sm' | 'md' | 'lg';
  type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
  type Node = unknown;
  type Component<Props> = (props: Props & { children?: Node }) => Node;

  export interface Atom<T> {
    readonly initial: T;
  }
  export function atom<T>(initial: T): Atom<T>;
  export function read<T>(source: Atom<T>): T;
  export function set<T>(target: Atom<T>, value: T): void;

  export const plugin: {
    request<K extends keyof PluginRequests>(
      name: K,
      ...args: PluginRequests[K] extends { input: infer I } ? [input: I] : []
    ): Promise<PluginRequests[K]['output']>;
  };

  export const Stack: Component<{ gap?: Gap }>;
  export const Row: Component<{ gap?: Gap }>;
  export const Heading: Component<{ level?: 1 | 2 | 3 }>;
  export const Text: Component<{
    muted?: boolean;
    size?: 'xs' | 'sm' | 'md';
    weight?: 'regular' | 'medium' | 'semibold';
  }>;
  export const Callout: Component<{ tone?: Tone; title?: string }>;
  export const Field: Component<{ label: string; description?: string; error?: string }>;
  export const Button: Component<{
    variant?: 'solid' | 'outline' | 'ghost';
    tone?: Tone;
    disabled?: boolean;
    onPress?: () => unknown;
  }>;
  export const Input: Component<{
    label: string;
    labelHidden?: boolean;
    value?: string;
    placeholder?: string;
    type?: 'text' | 'search' | 'password';
    disabled?: boolean;
    onChange?: (value: string) => void;
    onSubmit?: (value: string) => void;
  }>;
}

declare namespace JSX {
  type Element = unknown;
  interface ElementChildrenAttribute {
    children: unknown;
  }
}
