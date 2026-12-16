// Minimal typings for the part of Orca's worker API this plugin uses. Orca generates the full
// set with `orca plugin types`, which needs a desktop install; this keeps `tsc` working anywhere.
declare module 'orca/worker' {
  export interface OrcaWorkerApi {
    commands: {
      register(commandId: string, handler: (args: unknown) => unknown): void;
    };
    host: {
      call(method: 'settings.get', params: object): Promise<{ settings: Record<string, unknown> }>;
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
