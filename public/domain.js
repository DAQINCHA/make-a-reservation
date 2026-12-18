export const titles={bookings:'预约记录',rooms:'影棚状态',people:'人员配置'};
export const singular={bookings:'预约',rooms:'摄影间',people:'人员'};
export const columns={bookings:[['name','拍摄主题'],['roomId','摄影间'],['personId','预约人'],['time','预约时间'],['status','状态'],['note','备注']],rooms:[['name','摄影间名称'],['code','空间编号'],['status','当前状态'],['recent','最近使用人'],['kind','类型'],['area','面积（㎡）'],['location','位置'],['equipment','设备配置'],['note','空间说明']],people:[['name','姓名'],['role','角色'],['team','所属团队'],['email','邮箱'],['phone','电话'],['note','人员备注']]};
export function orderedColumns(entity,data){
    const available=[...columns[entity],...data.fields[entity].map(f=>[f.id,f.name])],byId=new Map(available);
    const order=[...(data.columnOrder?.[entity]||[]),...available.map(([id])=>id)];
    return [...new Set(order)].filter(id=>byId.has(id)).map(id=>[id,byId.get(id)]);
}
export const colors={violet:'鸢尾紫',blue:'雾蓝',orange:'暖橙',green:'松绿',rose:'玫瑰',slate:'石墨',crimson:'绯红',amber:'琥珀',lime:'青柠',emerald:'翡翠',teal:'青碧',cyan:'湖青',sky:'晴空',indigo:'靛蓝',plum:'梅紫',fuchsia:'洋红',coral:'珊瑚',sand:'沙金'};
export const groups=[['彩色',['crimson','orange','amber','green','teal','blue','violet','rose']],['中性',['sand','slate']]];
export const palette=groups.flatMap(g=>g[1]);
export const dateInput=(d=Date.now())=>new Date(new Date(d).getTime()+8*3600000).toISOString().slice(0,16);
export const dayKey=d=>dateInput(d).slice(0,10);
export const timeText=d=>dateInput(d).slice(11,16);
export const dateText=d=>{const s=dateInput(d);return s.slice(5,7)+'月'+s.slice(8,10)+'日';};
export const endDay=b=>dayKey(Date.parse(b.end)-1);
export const allDay=b=>timeText(b.start)==='00:00'&&timeText(b.end)==='00:00';
export const addDays=(iso,n)=>dayKey(Date.parse(iso+'T00:00+08:00')+n*86400000);
export const diffDays=(a,b)=>Math.round((Date.parse(b+'T00:00+08:00')-Date.parse(a+'T00:00+08:00'))/86400000);
export const weekdayOf=iso=>new Date(Date.parse(iso+'T00:00+08:00')+8*3600000).getUTCDay();
export const shortDay=iso=>{const[,m,d]=String(iso).slice(0,10).split('-');return `${Number(m)}月${Number(d)}日`;};
// 按「长度 + 首尾元素」识别数组是否换过内容，命中就复用上次的索引。
function cachedIndex(cache,bookings,build){
    const length=bookings.length,first=bookings[0],last=bookings[length-1];
    let cached=cache.get(bookings);
    if(cached&&cached.length===length&&cached.first===first&&cached.last===last)return cached;
    cached={length,first,last,...build(bookings)};
    cache.set(bookings,cached);
    return cached;
}
const dayIndexCache=new WeakMap();
function bookingDayIndex(bookings){
    return cachedIndex(dayIndexCache,bookings,list=>{
        const byRoom=new Map();
        for(const b of list){
            const items=byRoom.get(b.roomId)||[];
            items.push({b,sDay:dayKey(b.start),eDay:endDay(b)});
            byRoom.set(b.roomId,items);
        }
        return {byRoom};
    });
}
export function bookingOnDay(bookings,roomId,iso,excludeId=''){
    return bookingDayIndex(bookings).byRoom.get(roomId)?.find(item=>item.b.id!==excludeId&&item.sDay<=iso&&item.eDay>=iso)?.b||null;
}
export function rangeConflicts(bookings,roomId,start,end,excludeId=''){
    const out=[];
    if(!roomId||!start||!end||start>end)return out;
    const list=bookingDayIndex(bookings).byRoom.get(roomId),total=diffDays(start,end);
    if(!list||!(total>=0))return out;
    const picked=new Array(total+1);
    let any=false;
    for(const item of list){
        if(item.b.id===excludeId||item.sDay>end||item.eDay<start)continue;
        const from=item.sDay>start?item.sDay:start,to=item.eDay<end?item.eDay:end;
        const lo=Math.max(0,diffDays(start,from)),hi=Math.min(total,diffDays(start,to));
        for(let i=lo;i<=hi;i+=1)if(picked[i]===undefined){picked[i]=item.b;any=true;}
    }
    if(!any)return out;
    for(let i=0;i<=total;i+=1)if(picked[i]!==undefined)out.push({day:addDays(start,i),booking:picked[i]});
    return out;
}
export const range=(start,end,previous)=>({start:previous&&start===dayKey(previous.start)?previous.start:new Date(start+'T00:00+08:00').toISOString(),end:previous&&end===endDay(previous)?previous.end:new Date(Date.parse(end+'T00:00+08:00')+86400000).toISOString()});
export const bookingStatus=(b,now=Date.now())=>Date.parse(b.start)>now?'待开始':Date.parse(b.end)>now?'使用中':'已结束';
const roomIndexCache=new WeakMap();
function roomBookingIndex(bookings){
    return cachedIndex(roomIndexCache,bookings,list=>{
        const byRoom=new Map();
        list.forEach((b,order)=>{
            const items=byRoom.get(b.roomId)||[];
            items.push({b,startMs:Date.parse(b.start),endMs:Date.parse(b.end),order});
            byRoom.set(b.roomId,items);
        });
        for(const items of byRoom.values())items.sort((a,b)=>a.startMs-b.startMs||a.order-b.order);
        return {byRoom};
    });
}
export function roomInfo(room,data,now=Date.now()){
    const list=roomBookingIndex(data.bookings).byRoom.get(room.id);
    if(!list)return {active:undefined,recent:undefined,next:undefined};
    let active,activeOrder=Infinity,recent,recentStart=-Infinity,recentOrder=Infinity,next,nextStart=Infinity,nextOrder=Infinity;
    for(const {b,startMs,endMs,order} of list){
        if(startMs>now){
            if(startMs<nextStart||(startMs===nextStart&&order<nextOrder)){next=b;nextStart=startMs;nextOrder=order;}
            continue;
        }
        if(now<endMs&&order<activeOrder){active=b;activeOrder=order;}
        if(startMs>recentStart||(startMs===recentStart&&order<recentOrder)){recent=b;recentStart=startMs;recentOrder=order;}
    }
    return {active,recent,next};
}
export const roomStatus=(r,d,now)=>r.blocked?'不可预约':roomInfo(r,d,now).active?'使用中':'可预约';
export const compareEnd=(a,b)=>Date.parse(b.end)-Date.parse(a.end);
export function reorder(rows,source,target){const a=rows.findIndex(r=>r.id===source),b=rows.findIndex(r=>r.id===target);if(a<0||b<0||a===b)return rows;const next=rows.slice();next.splice(b,0,next.splice(a,1)[0]);return next;}
export const avatarSrc=(p,v)=>'/api/avatars?personId='+encodeURIComponent(p)+(v?'&v='+v:'');
// Compare the original form, local edits and latest record before rebasing a save.
export function mergeRecord(base,draft,latest){
    if(!latest)throw Error('这条记录已被删除，无法保存。请关闭窗口并查看最新记录。');
    const merged={...latest,extra:{...latest.extra}},conflicts=[];
    const old=base||{},mine=draft||{};
    const equal=(key,a,b)=>(key==='blocked'||key==='disabled')?!!a===!!b:a===b;
    for(const key of new Set([...Object.keys(old),...Object.keys(mine)])){
        if(key==='id'||key==='extra')continue;
        if(equal(key,mine[key],old[key]))continue;
        if(!equal(key,latest[key],old[key])&&!equal(key,latest[key],mine[key]))conflicts.push(key);
        else if(mine[key]===undefined)delete merged[key];
        else merged[key]=mine[key];
    }
    const startMs=Date.parse(merged.start),endMs=Date.parse(merged.end);
    if(Number.isFinite(startMs)&&Number.isFinite(endMs)){
        const changed=(record,key)=>!equal(key,record[key],old[key]);
        const draftStart=changed(mine,'start'),draftEnd=changed(mine,'end');
        const latestStart=changed(latest,'start'),latestEnd=changed(latest,'end');
        const splitEdit=(draftStart&&!draftEnd&&latestEnd&&!latestStart)||(draftEnd&&!draftStart&&latestStart&&!latestEnd);
        if(splitEdit||startMs>=endMs)for(const key of ['start','end'])if(!conflicts.includes(key))conflicts.push(key);
    }
    for(const key of new Set([...Object.keys(old.extra||{}),...Object.keys(mine.extra||{})])){
        const before=old.extra?.[key]||'',value=mine.extra?.[key]||'',theirs=latest.extra?.[key]||'';
        if(value===before)continue;
        if(theirs!==before&&theirs!==value)conflicts.push(key);
        else merged.extra[key]=value;
    }
    if(!conflicts.length)return merged;
    const labels={name:'名称',roomId:'摄影间',personId:'预约人',start:'开始日期',end:'结束日期',blocked:'屏蔽状态',disabled:'停用状态',note:'备注',avatar:'头像',...Object.fromEntries(Object.values(columns).flat())};
    throw Error('以下内容也被其他人修改：'+conflicts.map(k=>labels[k]||'自定义信息').join('、')+'。您的填写内容仍保留，请先复制需要保留的内容，再关闭并重新打开记录核对。');
}
export function imageInfo(b){const n=(a,s=2,l=false)=>{let v=0;for(let i=0;i<s;i++)v=v*256+b[a+(l?s-1-i:i)];return v;};const str=(a,z)=>String.fromCharCode(...b.slice(a,z));let mime,w,h;if(b.length>=24&&str(0,8)==='\x89PNG\r\n\x1a\n'&&str(12,16)==='IHDR'){mime='image/png';w=n(16,4);h=n(20,4);}else if(b.length>=10&&['GIF87a','GIF89a'].includes(str(0,6))){mime='image/gif';w=n(6,2,true);h=n(8,2,true);}else if(b.length>=16&&str(0,4)==='RIFF'&&str(8,12)==='WEBP'){mime='image/webp';const k=str(12,16);if(k==='VP8 '&&b.length>=30){w=n(26,2,true)&16383;h=n(28,2,true)&16383;}else if(k==='VP8L'&&b.length>=25){const bits=n(21,4,true);w=(bits&16383)+1;h=((bits>>>14)&16383)+1;}else if(k==='VP8X'&&b.length>=30){w=n(24,3,true)+1;h=n(27,3,true)+1;}}else if(b[0]===255&&b[1]===216){let a=2;while(a+9<=b.length){if(b[a]!==255){a++;continue;}const m=b[a+1];if(m===255){a++;continue;}if(m===1||(m>=208&&m<=217)){a+=2;continue;}if(m===218)break;const l=n(a+2);if(l<2)break;if(m>=192&&m<=207&&![196,200,204].includes(m)){mime='image/jpeg';h=n(a+5);w=n(a+7);break;}a+=2+l;}}return w&&h?{mime,width:w,height:h}:null;}
export function avatarError(size,info){if(size>3*1024*1024)return '图片不能超过 3MB';if(!info)return '无法读取图片信息，请上传 PNG、JPEG、WebP 或 GIF 图片';if(info.width>2048||info.height>2048)return `图片尺寸不能超过 2048×2048 像素（当前 ${info.width}×${info.height}）`;}

// 供界面做 O(1) 查询的 id 索引；工作区对象整体替换时才重建。
const indexCache=new WeakMap();
export function getIndex(data){
    let index=indexCache.get(data);
    if(index)return index;
    const byPerson=new Map();
    for(const b of data.bookings){
        const list=byPerson.get(b.personId)||[];
        list.push(b);
        byPerson.set(b.personId,list);
    }
    index={roomsById:new Map(data.rooms.map(r=>[r.id,r])),peopleById:new Map(data.people.map(p=>[p.id,p])),bookingsByPerson:byPerson};
    indexCache.set(data,index);
    return index;
}
export function honeycombLayout(n,maxCols){
    const total=Math.max(0,Math.floor(Number(n)||0)),cap=Math.max(1,Math.floor(Number(maxCols)||5));
    if(!total)return [];
    // 优先使用奇数行做上下对称的蜂窝煤；逐行增加直到能容纳全部人数。
    for(let rows=1;rows<=total+2&&rows<=81;rows+=2){
        const base=Math.floor(total/rows),r=(rows-1)/2;
        if(base<1||base>cap)continue;
        const counts=Array(rows).fill(base),units=[];
        let extra=total-base*rows,centerAdded=0,progress=true;
        for(let d=1;d<r;d+=1)units.push([r-d,r+d]);
        units.push([r]);
        for(let d=r;d>=1;d-=1)units.push([r-d,r+d]);
        while(extra>0&&progress){
            progress=false;
            for(const [a,b] of units){
                if(extra<=0)break;
                if(b===undefined){
                    if(centerAdded>=2||counts[a]>=cap)continue;
                    counts[a]+=1;centerAdded+=1;extra-=1;progress=true;
                }else if(extra>=2&&counts[a]<cap&&counts[b]<cap){
                    counts[a]+=1;counts[b]+=1;extra-=2;progress=true;
                }
            }
        }
        if(extra===0&&counts.every(count=>count>=1&&count<=cap)&&!(total>=5&&counts.some(count=>count===1)))return counts;
    }
    // 兜底：人数无法对称铺开时，按行数均匀分配，保持每行不空、不超上限。
    const rows=Math.max(1,Math.ceil(total/cap)),counts=Array(rows).fill(Math.floor(total/rows));
    let extra=total-counts[0]*rows;
    const middle=Math.floor((rows-1)/2),order=[middle];
    for(let d=1;d<=Math.max(middle,rows-1-middle);d+=1)order.push(middle+d,middle-d);
    for(const index of order)if(extra>0&&index>=0&&index<rows&&counts[index]<cap){counts[index]+=1;extra-=1;}
    return counts;
}
export function shortRoomName(name){
    const text=String(name||'').trim();
    return text.replace(/^豪华/,'').replace(/(?:摄影棚|摄影间|摄影房|实景间|实景棚|房|棚|间)/g,'').replace(/[\s·\-—]+/g,'')||text;
}
export function parseBootCache(raw){
    try{
        const saved=JSON.parse(raw),data=saved&&saved.data;
        if(!saved||typeof saved!=='object')return null;
        if(saved.kind==='workspace')return saved.user&&data&&Array.isArray(data.rooms)&&Array.isArray(data.people)&&Array.isArray(data.bookings)?saved:null;
        return saved.kind==='identities'&&Array.isArray(saved.identities)?saved:null;
    }catch(error){return null;}
}
