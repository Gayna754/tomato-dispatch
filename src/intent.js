// Multinomial naive Bayes intent classifier trained on labeled support examples.
// Only intent is predicted. Order facts come exclusively from the authorized tool.
const examples={
  location:['where is my order','where is my rider','track my food','show delivery location','when will my food arrive','what is my eta','is my delivery nearby','where is the driver'],
  delay:['why is my order late','why the delay','my food is taking too long','what caused the delay','why has my delivery not arrived','explain the lateness','is my order delayed','why is it slow']
};
const words=s=>s.toLowerCase().match(/[a-z]+/g)||[];
const counts={},vocab=new Set();
for(const [intent,rows] of Object.entries(examples)) {
  const freq=new Map();let total=0;
  for(const row of rows) for(const word of words(row)) {
    vocab.add(word);freq.set(word,(freq.get(word)||0)+1);total++;
  }
  counts[intent]={freq,total};
}
export function classifyIntent(question) {
  const tokens=words(question).filter(w=>vocab.has(w));
  let best='location',score=-Infinity;
  for(const [intent,{freq,total}] of Object.entries(counts)) {
    const p=tokens.reduce((sum,w)=>sum+Math.log(((freq.get(w)||0)+1)/(total+vocab.size)),0);
    if(p>score){score=p;best=intent;}
  }
  return best;
}
