export const paths={design:'design',figjam:'board',slides:'slides'};
export function fileInfo(raw){
  if(typeof raw!=='string'||/[\x00-\x20\\]/.test(raw))throw Error('Invalid Figma URL.');
  const m=/^https:\/\/(?:www\.)?figma\.com\/(design|file|board|slides)\/([A-Za-z0-9]{6,128})(?:\/[^/?#]*)?\/?(?:[?#].*)?$/.exec(raw);
  if(!m)throw Error('Invalid Figma URL.');
  const editorType=m[1]==='board'?'figjam':m[1]==='slides'?'slides':'design';
  return {editorType,fileKey:m[2],fileUrl:'https://www.figma.com/'+paths[editorType]+'/'+m[2]+'/Bridge-Design'};
}
export function canonicalUrl(raw){
  const f=fileInfo(raw);
  if(f.editorType!=='design')throw Error('Only a Figma Design file is allowed.');
  return f.fileUrl;
}
