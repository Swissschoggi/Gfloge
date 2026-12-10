// Minimal ambient types for the parts of web-push this server uses.
// The published package types are CommonJS-oriented and do not resolve cleanly
// under moduleResolution: NodeNext in this workspace.
declare module 'web-push' {
  interface PushSubscription {
    endpoint: string
    keys: { p256dh: string; auth: string }
  }

  interface SendResult {
    statusCode: number
    body: string
    headers: Record<string, string>
  }

  interface WebPush {
    generateVAPIDKeys(): { publicKey: string; privateKey: string }
    setVapidDetails(subject: string, publicKey: string, privateKey: string): void
    sendNotification(subscription: PushSubscription, payload?: string | Buffer | null): Promise<SendResult>
  }

  const webpush: WebPush
  export default webpush
}
