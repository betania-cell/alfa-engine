const fs = require('fs');
let js = fs.readFileSync(__dirname + '/build/engine.js', 'utf8').replace(/<\/script/gi, '<\\/script');
js = js.replace(/^"use strict";\s*/m, '');
const html = fs.readFileSync(__dirname + '/page.template.html', 'utf8').replace('__ENGINE__', () => js);
fs.writeFileSync(__dirname + '/alfa-motor-teste.html', html);
console.log('página gerada:', (html.length / 1024).toFixed(0) + ' KB');
