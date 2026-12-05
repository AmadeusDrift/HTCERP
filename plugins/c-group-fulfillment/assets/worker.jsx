#target photoshop
(function () {
    var cfg = POD_JOB, ppi = 300, width = 6732, cell = 3307, gap = 118;
    var oldUnits = app.preferences.rulerUnits, oldDialogs = app.displayDialogs;
    var previous = app.documents.length ? app.activeDocument : null;
    var sheet = null, source = null, completed = [], outputs = [], placements = [];
    function quote(s) {
        return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
            .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"';
    }
    function report(ok, message) {
        var paths = [], i;
        for (i = 0; i < outputs.length; i++) { paths.push(quote(outputs[i])); }
        var f = new File(cfg.resultFile); f.encoding = 'UTF8';
        if (!f.open('w')) { throw new Error('无法写入执行状态'); }
        f.write('{"success":' + ok + ',"message":' + quote(message) +
            ',"completed":[' + completed.join(',') + '],"outputs":[' + paths.join(',') +
            '],"placements":[' + placements.join(',') + ']}');
        f.close();
    }
    function findOpen(file) {
        for (var i = 0; i < app.documents.length; i++) {
            try {
                if (app.documents[i].fullName.fsName.toLowerCase() === file.fsName.toLowerCase()) {
                    return app.documents[i];
                }
            } catch (ignored) {}
        }
        return null;
    }
    try {
        app.preferences.rulerUnits = Units.PIXELS; app.displayDialogs = DialogModes.NO;
        var perPage = cfg.maxRows * 2;
        var pages = cfg.pages ? cfg.pages.length : Math.ceil(cfg.files.length / perPage);
        for (var page = 0; page < pages; page++) {
            var planned = cfg.pages ? cfg.pages[page] : null;
            var start = completed.length, count = planned ? planned.pieces.length : Math.min(perPage, cfg.files.length - start);
            var rows = Math.ceil(count / 2), height = rows * cell + (rows - 1) * gap;
            var stem = '排版_' + ('0' + (page + 1)).slice(-2) + '_' + count + '张_300ppi';
            sheet = app.documents.add(UnitValue(planned ? planned.width : width, 'px'),
                UnitValue(planned ? planned.height : height, 'px'), ppi,
                stem, NewDocumentMode.RGB, DocumentFill.TRANSPARENT, 1,
                BitsPerChannelType.EIGHT, 'sRGB IEC61966-2.1');
            var blank = sheet.activeLayer;
            var audit = [];
            for (var i = 0; i < count; i++) {
                var item = planned ? planned.pieces[i] : cfg.files[start + i];
                var file = new File(item.path), opened = findOpen(file);
                source = opened ? opened.duplicate('排版临时图片', false) : app.open(file);
                app.activeDocument = source;
                if (source.mode !== DocumentMode.RGB) { source.changeMode(ChangeMode.RGB); }
                if (source.layers.length > 1) { source.mergeVisibleLayers(); }
                source.bitsPerChannel = BitsPerChannelType.EIGHT;
                source.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, true);
                source.trim(TrimType.TRANSPARENT, true, true, true, true);
                var sw = source.width.as('px'), sh = source.height.as('px');
                var cw = planned ? item.width : cell, ch = planned ? item.height : cell;
                var scale = Math.min(cw / sw, ch / sh), w = Math.max(1, Math.round(sw * scale));
                var h = Math.max(1, Math.round(sh * scale));
                source.resizeImage(UnitValue(w, 'px'), UnitValue(h, 'px'), ppi, ResampleMethod.BICUBIC);
                var b = source.activeLayer.bounds, left = b[0].as('px'), top = b[1].as('px');
                if (b[2].as('px') <= left || b[3].as('px') <= top) {
                    throw new Error('空白图片：' + item.name);
                }
                var layer = source.activeLayer.duplicate(sheet, ElementPlacement.PLACEATBEGINNING);
                source.close(SaveOptions.DONOTSAVECHANGES); source = null;
                app.activeDocument = sheet; sheet.activeLayer = layer;
                layer.name = (planned ? item.id : ('0' + (i + 1)).slice(-2)) + '_' + item.name.replace(/\.png$/i, '');
                var x = (planned ? item.x : i % 2 * (cell + gap)) + Math.floor((cw - w) / 2);
                var y = planned ? item.y : Math.floor(i / 2) * (cell + gap);
                b = layer.bounds;
                layer.translate(UnitValue(x + left - b[0].as('px'), 'px'),
                    UnitValue(y - b[1].as('px'), 'px'));
                if (planned) {
                    b = layer.bounds;
                    audit.push('{"id":' + quote(item.id) + ',"name":' + quote(item.name) + ',"bounds":[' +
                        [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')].join(',') + ']}');
                }
            }
            blank.remove();
            var png = new PNGSaveOptions(); png.compression = 6; png.interlaced = false;
            var pngPath = cfg.outputFolder + '/' + stem + '.png';
            sheet.saveAs(new File(pngPath), png, true, Extension.LOWERCASE); outputs.push(pngPath);
            if (cfg.savePsd) {
                var psd = new PhotoshopSaveOptions(); psd.layers = true;
                psd.embedColorProfile = true; psd.maximizeCompatibility = true;
                sheet.saveAs(new File(cfg.outputFolder + '/' + stem + '.psd'), psd, false, Extension.LOWERCASE);
            }
            for (var j = 0; j < count; j++) { completed.push(start + j); }
            if (planned) { placements.push('[' + audit.join(',') + ']'); }
            report(false, '正在处理第 ' + (page + 1) + '/' + pages + ' 页');
            sheet.close(SaveOptions.DONOTSAVECHANGES); sheet = null;
        }
        report(true, '全部完成');
    } catch (err) {
        report(false, err.message);
    } finally {
        try { if (source) { source.close(SaveOptions.DONOTSAVECHANGES); } } catch (e1) {}
        try { if (sheet) { sheet.close(SaveOptions.DONOTSAVECHANGES); } } catch (e2) {}
        app.preferences.rulerUnits = oldUnits; app.displayDialogs = oldDialogs;
        try { if (previous) { app.activeDocument = previous; } } catch (e3) {}
    }
    'POD_JOB_FINISHED';
})();
