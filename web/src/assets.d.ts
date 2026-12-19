declare module '*.css'
declare module '*.svg?raw' {
  const content: string
  export default content
}

declare module '*.svg?no-inline' {
  const url: string
  export default url
}
declare module '*.woff2?url' {
  const url: string
  export default url
}


declare module '*.woff2?inline' {
  const url: string
  export default url
}
