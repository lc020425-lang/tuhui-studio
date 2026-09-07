export interface VerifiedImageSize {requestedWidth:number;requestedHeight:number;actualWidth:number;actualHeight:number;matchesRequest:boolean}
export interface ImageSizeDiagnostic {version:1;requestedWidth:number;requestedHeight:number;actualWidth:number;actualHeight:number}
const dimension=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=100000;
export function measuredImageSize(requested:{width:number;height:number},stored:{width?:number;height?:number}):ImageSizeDiagnostic|null{
 if(!dimension(requested.width)||!dimension(requested.height)||!dimension(stored.width)||!dimension(stored.height))return null;
 return {version:1,requestedWidth:requested.width,requestedHeight:requested.height,actualWidth:stored.width,actualHeight:stored.height};
}
/** Never treat legacy request fields or untrusted provider diagnostics as measured geometry. */
export function verifiedImageSize(record:{status:string;diagnostics?:string|null;width:number;height:number}):VerifiedImageSize|null{
 if(record.status!=='completed'||!record.diagnostics)return null;
 try{const value=JSON.parse(record.diagnostics).image_size;
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||![value.requestedWidth,value.requestedHeight,value.actualWidth,value.actualHeight].every(dimension)||value.actualWidth!==record.width||value.actualHeight!==record.height)return null;
  return {requestedWidth:value.requestedWidth,requestedHeight:value.requestedHeight,actualWidth:value.actualWidth,actualHeight:value.actualHeight,matchesRequest:value.requestedWidth===value.actualWidth&&value.requestedHeight===value.actualHeight};
 }catch{return null;}
}
