/** Only use for outcomes the adapter can establish from a complete rejection or
 * a local check. Never put raw upstream messages, URLs or credentials here. */
export class ImageRequestRejected extends Error {
 constructor(public readonly code:'PROVIDER_REJECTED'|'MODEL_CONFIGURATION_CHANGED'|'OUTPUT_FORMAT_UNSUPPORTED'|'OUTPUT_DIMENSION_MISMATCH'|'PROMPT_TOO_LARGE',public readonly requestSent:boolean){super('Image request did not satisfy the declared contract');this.name='ImageRequestRejected';}
}
