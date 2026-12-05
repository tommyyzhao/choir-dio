declare const __CHOIR_DIO_WORKLET_URL__: string | undefined;

declare module "*?worker&url" {
  const workerAssetUrl: string;
  export default workerAssetUrl;
}
