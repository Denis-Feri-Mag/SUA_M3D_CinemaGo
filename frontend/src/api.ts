export type User = {id:string; name:string; email:string; role:string};
export type Session = {token:string; refreshToken:string; user:User};
export type Movie = {id:number; title:string; genre:string; duration:number; description:string; posterUrl?:string|null};
export type Screening = {id:number; movieId:number; startsAt:string; hall:string; seatRows:number; seatsPerRow:number; price:number};
export type Seat = {row:number; number:number};
export type Reservation = {id:number; screeningId:number; seats:Seat[]; status:string};
export type Payment = {id:number; reservationId:number; userId:string; amount:number; method:string; status:string};
export type Review = {id:number; rating:number; comment:string};
export type Notice = {id:number; message:string};
let session:Session|null = null;
export function setSession(value:Session|null){session=value;}
export async function api<T>(path:string, method='GET', body?:unknown, retry=true):Promise<T>{
 const headers:Record<string,string> = {};
 if(body!==undefined) headers['Content-Type']='application/json';
 if(session) headers.Authorization=`Bearer ${session.token}`;
 const response=await fetch('/api'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 if(response.status===401 && session && retry && !path.startsWith('/users/login')){
   const current=session;
   const tokens=await api<{token:string;refreshToken:string}>('/users/refresh','POST',{refreshToken:current.refreshToken},false);
   session={...current,...tokens}; return api<T>(path,method,body,false);
 }
 const raw=await response.text();
 let data:any; try{data=raw?JSON.parse(raw):undefined;}catch{throw new Error(`Neveljaven odgovor API (${response.status})`);}
 if(!response.ok) throw new Error(data?.error || `API: ${response.status}`);
 return data as T;
}
export async function list<T>(path:string):Promise<T[]>{
 const result:T[]=[];
 for(let page=1;;page++){
   const data=await api<T[]|{items:T[];total?:number}>(`${path}${path.includes('?')?'&':'?'}page=${page}&pageSize=100`);
   if(Array.isArray(data))return data;
   if(!Array.isArray(data.items))throw new Error('Neveljaven seznam API');
   result.push(...data.items);
   if(data.total===undefined||result.length>=data.total||!data.items.length)return result;
 }
}
