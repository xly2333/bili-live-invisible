// Minimal upstream declarations for the isolated registry type check.
declare const unsafeWindow: Window
declare const componentsTags: { live: string }

declare module '@/core/utils/urls' {
  export const liveUrls: Array<string | RegExp>
}

declare module '@/components/define' {
  export function defineComponentMetadata<T extends {
    name: string
    displayName: string
    tags: string[]
    urlInclude: Array<string | RegExp>
    author: Array<{ name: string; link: string }>
    entry: () => void
    reload: () => void
    unload: () => void
  }>(metadata: T): T
}
