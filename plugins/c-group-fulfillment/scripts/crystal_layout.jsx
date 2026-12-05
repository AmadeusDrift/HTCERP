#target illustrator

var folder = File($.fileName).parent;
var input = new File(folder + '/job.json');
if (!input.open('r')) throw Error('Cannot read crystal layout job');
var work = eval('(' + input.read() + ')');
input.close();
var mm = 72 / 25.4;
var previous = app.userInteractionLevel;
var doc = null;
var audit = [];
var black = new RGBColor();
black.red = black.green = black.blue = 0;

function outline(layer, value, x, y, size, font, centered, left, top) {
    var text = layer.textFrames.add();
    text.contents = value;
    var attributes = text.textRange.characterAttributes;
    attributes.size = size;
    attributes.textFont = app.textFonts.getByName(font);
    attributes.fillColor = black;
    var path = text.createOutline();
    path.name = value;
    var bounds = path.geometricBounds;
    path.position = [(left + x) * mm - (centered ? (bounds[2] - bounds[0]) / 2 : 0), (top - y) * mm];
    bounds = path.geometricBounds;
    return [bounds[0] / mm - left, top - bounds[1] / mm, bounds[2] / mm - left, top - bounds[3] / mm];
}

try {
    app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
    doc = app.documents.add(DocumentColorSpace.RGB, work.width * mm, work.height * mm);
    var ink = doc.layers[0];
    ink.name = '\u5370\u82b1';
    var labels = doc.layers.add();
    labels.name = '\u62e3\u8d27\u7f16\u53f7\u548c SKU';
    var groups = doc.layers.add();
    groups.name = '\u4ea7\u54c1\u548c\u989c\u8272\u5206\u7ec4';
    ink.printable = labels.printable = groups.printable = true;
    var pieceCount = 0;
    var headerCount = 0;
    for (var page = 0; page < work.pages.length; page++) {
        var left = (page % 8) * (work.width + 20);
        var top = work.height - Math.floor(page / 8) * (work.height + 20);
        var board = [left * mm, top * mm, (left + work.width) * mm, (top - work.height) * mm];
        if (page === 0) doc.artboards[0].artboardRect = board;
        else doc.artboards.add(board);
        doc.artboards[page].name = 'P' + (page + 1);
        var rows = work.pages[page];
        var pageAudit = [];
        for (var row = 0; row < rows.length; row++) {
            var band = rows[row];
            var headers = [];
            for (var j = 0; j < band.headers.length; j++) {
                var heading = band.headers[j];
                var header = outline(groups, heading.label, heading.x, band.y, work.headerFontPt,
                                     'MicrosoftYaHei-Bold', false, left, top);
                headers.push('[' + header.join(',') + ']');
                headerCount++;
            }
            var pieces = [];
            for (var i = 0; i < band.pieces.length; i++) {
                var piece = band.pieces[i];
                if (!/^[A-Z0-9._-]+$/i.test(piece.name) || !/^\d+$/.test(piece.id)) throw Error('Invalid piece name');
                var item = ink.placedItems.add();
                item.file = new File(piece.path);
                item.name = piece.id + ' ' + piece.sku;
                item.width = piece.w * mm;
                item.height = piece.h * mm;
                item.position = [(left + piece.x) * mm, (top - piece.y) * mm];
                item.embed();
                var tag = outline(labels, piece.label, piece.x + piece.w / 2, piece.y + piece.h + work.gap,
                                  work.fontPt, 'Consolas', true, left, top);
                var art = [piece.x, piece.y, piece.x + piece.w, piece.y + piece.h];
                pieces.push('{"id":"' + piece.id + '","name":"' + piece.name + '","art":[' + art.join(',') +
                            '],"sku":[' + tag.join(',') + ']}');
                pieceCount++;
            }
            pageAudit.push('{"headers":[' + headers.join(',') + '],"pieces":[' + pieces.join(',') + ']}');
        }
        audit.push('[' + pageAudit.join(',') + ']');
    }
    var file = new File(folder + '/\u6c34\u6676\u6807.ai');
    var options = new IllustratorSaveOptions();
    options.pdfCompatible = true;
    options.compressed = true;
    doc.saveAs(file, options);
    doc.close(SaveOptions.DONOTSAVECHANGES);
    doc = app.open(file);
    if (doc.artboards.length !== work.pages.length || doc.layers.length !== 3 ||
        !doc.layers[0].printable || !doc.layers[1].printable || !doc.layers[2].printable ||
        doc.layers[0].groupItems.length !== headerCount || doc.layers[1].groupItems.length !== pieceCount ||
        doc.layers[2].rasterItems.length !== pieceCount || doc.placedItems.length !== 0) {
        throw Error('Production file contents changed during save');
    }
    var output = new File(folder + '/result.json');
    if (!output.open('w')) throw Error('Cannot save crystal layout audit');
    output.write('[' + audit.join(',') + ']');
    output.close();
} finally {
    if (doc) doc.close(SaveOptions.DONOTSAVECHANGES);
    app.userInteractionLevel = previous;
}
