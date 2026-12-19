(function ($) {
	'use strict';

	function formatMoney(amount) {
		var cfg = window.lpcCustomizer || {};
		var decimals = typeof cfg.decimals === 'number' ? cfg.decimals : 2;
		var decSep = cfg.decimalSep || ',';
		var thouSep = cfg.thousandSep || ' ';
		var symbol = cfg.currencySymbol || '€';
		var fixed = amount.toFixed(decimals);
		var parts = fixed.split('.');
		parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, thouSep);
		return parts.join(decSep) + '\u00a0' + symbol;
	}

	function formatPrice(amount) {
		if (window.lpcCustomizer && window.lpcCustomizer.formattedZero && amount <= 0) {
			return window.lpcCustomizer.formattedZero;
		}
		return formatMoney(amount);
	}

	/*
	 * Taille maximale du texte (règles client du 20/11/2026) : celle de « ORMESSO » dans la zone
	 * « Sponsor bas du dos (texte) » du Maillot Storm (cadre en ratio du ghost 1:1). Un texte plus long
	 * rapetisse pour tenir dans son cadre ; un texte court ne dépasse jamais cette taille.
	 * Le plafond ne vaut que pour le texte en lettres (noms, initiales, sponsor texte) : les numéros
	 * (dos, short, bas d'ensemble) ont la taille d'un numéro à deux chiffres dans leur cadre, même avec
	 * un seul chiffre (précisé le 25/11/2026, voir getNumberFontSize).
	 */
	var MAX_SIZE_REFERENCE = { text: 'ORMESSO', width: 0.3248, height: 0.1329 };

	// Zones numéro : `number`, `bas_number`, `numero_short`…
	function isNumberZone(zoneId) {
		return /(^|_)(number|numero)(_|$)/.test(zoneId);
	}

	// Zones initiales : `initiales`, `initiales_short`…
	function isInitialsZone(zoneId) {
		return /(^|_)initiales(_|$)/.test(zoneId);
	}

	/*
	 * Saisie filtrée en direct (25/11/2026) : l'attribut `pattern` ne bloque qu'à l'envoi, on pouvait donc taper
	 * des lettres dans un numéro (et les voir sur l'aperçu). Pour un pattern de la forme `[classe]{m,n}`, `+` ou `*`,
	 * chaque caractère hors de la classe est retiré à la frappe ou au collage. Le serveur revérifie le pattern.
	 */
	function allowedCharsRegExp(pattern) {
		var m = /^(\[[^\]]+\])(\{\d+(,\d*)?\}|\+|\*)$/.exec(pattern || '');
		if (!m) {
			return null;
		}
		try {
			return new RegExp('^' + m[1] + '$');
		} catch (e) {
			return null;
		}
	}

	function filterInput(input, allowed) {
		var value = input.value;
		var kept = value.split('').filter(function (ch) {
			return allowed.test(ch);
		}).join('');
		if (kept === value) {
			return;
		}
		var caret = (input.selectionStart || value.length) - (value.length - kept.length);
		input.value = kept;
		try {
			input.setSelectionRange(Math.max(0, caret), Math.max(0, caret));
		} catch (e) {}
	}

	function LpcCustomizer(root, config) {
		this.root = root;
		this.config = config || {};
		this.zones = this.config.zones || {};
		this.addonsTotalEl = root.querySelector('[data-lpc-addons-total]');
		this.zoneInputs = root.querySelectorAll('[data-lpc-zone]');
		// Police et couleur : boutons radio par face (avant / dos), voir templates/product-customizer.php.
		this.fontInputs = root.querySelectorAll('[data-lpc-style="font"]');
		this.colorInputs = root.querySelectorAll('[data-lpc-style="color"]');
		this.maxSizeCache = {};
		this.fileInputs = root.querySelectorAll('input[type="file"][data-lpc-zone]');
		this.removeButtons = root.querySelectorAll('[data-lpc-zone-remove]');
		this.imageCache = {};
		this.pairs = [];
		this.body = root.querySelector('[data-lpc-body]');
		this.unavailableEl = root.querySelector('[data-lpc-unavailable]');
		this.fieldset = root.querySelector('.lpc-customizer__fields');
		this.viewImages = (window.lpcCustomizer && window.lpcCustomizer.viewImages) || { colors: {} };
		this.available = true;
		this.tabs = Array.prototype.slice.call(root.querySelectorAll('[data-lpc-tab]'));
	}

	// Face d'une zone : `face` explicite, sinon `back` pour la vue dos, `bas` pour le bas d'un ensemble
	// et `front` pour tout le reste (même règle que Style_Options::get_zone_face côté PHP).
	LpcCustomizer.prototype.getZoneFace = function (zone) {
		if (zone.face === 'front' || zone.face === 'back' || zone.face === 'bas') {
			return zone.face;
		}
		return zone.view === 'back' || zone.view === 'bas' ? zone.view : 'front';
	};

	// Vue où se trouve une face, si l'aperçu l'a (une face `back` sans vue dos ne change rien).
	LpcCustomizer.prototype.showFaceView = function (face) {
		var self = this;
		var hasView = this.tabs.some(function (tab) {
			return tab.getAttribute('data-lpc-tab') === face;
		});
		if (face && hasView) {
			self.showView(face);
		}
	};

	LpcCustomizer.prototype.getCheckedStyle = function (inputs, face) {
		var checked = null;
		var fallback = null;
		inputs.forEach(function (input) {
			if (!input.checked) {
				return;
			}
			if (input.getAttribute('data-lpc-face') === face) {
				checked = input;
			} else if (!fallback) {
				fallback = input;
			}
		});
		return checked || fallback;
	};

	LpcCustomizer.prototype.getFaceFont = function (face) {
		var input = this.getCheckedStyle(this.fontInputs, face);
		return (input && input.value) || 'Slicker';
	};

	LpcCustomizer.prototype.getFaceColor = function (face) {
		var input = this.getCheckedStyle(this.colorInputs, face);
		return (input && input.getAttribute('data-hex')) || '#000000';
	};

	LpcCustomizer.prototype.init = function () {
		var self = this;

		// Une paire image + canvas par vue (front, back, ou une vue par pièce d'un ensemble).
		this.root.querySelectorAll('[data-lpc-view-image]').forEach(function (img) {
			var viewName = img.getAttribute('data-lpc-view-image');
			var canvas = self.root.querySelector('[data-lpc-view-canvas="' + viewName + '"]');
			if (!canvas) {
				return;
			}
			self.pairs.push({
				img: img,
				canvas: canvas,
				view: viewName,
				draw: function (ctx, w, h) {
					self.drawView(ctx, w, h, viewName);
				},
			});
		});

		this.pairs.forEach(function (pair) {
			self.setupPair(pair);
		});

		this.zoneInputs.forEach(function (input) {
			var allowed = allowedCharsRegExp(input.getAttribute('pattern'));
			input.addEventListener('input', function () {
				if (allowed) {
					filterInput(input, allowed);
				}
				self.render();
				self.updateAddonsTotal();
			});
			// Le client voit la vue sur laquelle il personnalise (nom/numéro → dos).
			input.addEventListener('focus', function () {
				var zone = self.zones[input.getAttribute('data-lpc-zone')];
				if (zone && zone.view) {
					self.showView(zone.view);
				}
			});
		});

		this.bindTabs();

		// Police / couleur d'une face : l'aperçu montre la vue qu'elles stylent (bas → onglet du short).
		Array.prototype.slice.call(this.fontInputs).concat(Array.prototype.slice.call(this.colorInputs)).forEach(function (input) {
			input.addEventListener('change', function () {
				self.showFaceView(input.getAttribute('data-lpc-face'));
			});
		});

		this.fontInputs.forEach(function (input) {
			input.addEventListener('change', function () {
				self.render();
			});
		});

		this.colorInputs.forEach(function (input) {
			input.addEventListener('change', function () {
				self.render();
			});
		});

		this.fileInputs.forEach(function (input) {
			input.addEventListener('change', function () {
				self.onFileZoneChange(input);
			});
			self.updateRemoveButtonVisibility(input);
		});

		this.removeButtons.forEach(function (button) {
			button.addEventListener('click', function () {
				self.clearFileZone(button.getAttribute('data-lpc-zone-remove'));
			});
		});

		this.bindVariations();
		this.loadFonts().then(function () {
			self.render();
		});
		this.updateAddonsTotal();
	};

	// Onglets Face / Dos (motif WAI-ARIA tabs, activation automatique au clavier).
	LpcCustomizer.prototype.bindTabs = function () {
		var self = this;
		this.tabs.forEach(function (tab, index) {
			tab.addEventListener('click', function () {
				self.showView(tab.getAttribute('data-lpc-tab'));
			});
			tab.addEventListener('keydown', function (event) {
				var target = null;
				if (event.key === 'ArrowRight') {
					target = self.tabs[(index + 1) % self.tabs.length];
				} else if (event.key === 'ArrowLeft') {
					target = self.tabs[(index - 1 + self.tabs.length) % self.tabs.length];
				} else if (event.key === 'Home') {
					target = self.tabs[0];
				} else if (event.key === 'End') {
					target = self.tabs[self.tabs.length - 1];
				}
				if (target) {
					event.preventDefault();
					self.showView(target.getAttribute('data-lpc-tab'));
					target.focus();
				}
			});
		});
	};

	LpcCustomizer.prototype.showView = function (viewName) {
		var self = this;
		var found = false;
		this.tabs.forEach(function (tab) {
			if (tab.getAttribute('data-lpc-tab') === viewName) {
				found = true;
			}
		});
		if (!found) {
			return;
		}
		this.tabs.forEach(function (tab) {
			var active = tab.getAttribute('data-lpc-tab') === viewName;
			tab.setAttribute('aria-selected', active ? 'true' : 'false');
			tab.tabIndex = active ? 0 : -1;
		});
		this.root.querySelectorAll('[data-lpc-view]').forEach(function (panel) {
			panel.hidden = panel.getAttribute('data-lpc-view') !== viewName;
		});
		// Une vue masquée a une taille nulle : son canvas est dimensionné à l'affichage.
		this.pairs.forEach(function (pair) {
			if (pair.view === viewName) {
				self.syncCanvasSize(pair);
			}
		});
	};

	LpcCustomizer.prototype.loadFonts = function () {
		var fonts = new Set(['Slicker']);
		Object.keys(this.zones).forEach(function (zoneId) {
			var zone = this.zones[zoneId];
			if (zone.style && zone.style.font) {
				fonts.add(zone.style.font);
			}
		}, this);

		this.fontInputs.forEach(function (input) {
			if (input.value) {
				fonts.add(input.value);
			}
		});

		var promises = [];
		fonts.forEach(function (font) {
			if (document.fonts && document.fonts.load) {
				promises.push(document.fonts.load("normal 100px '" + font + "'"));
			}
		});
		return Promise.all(promises);
	};

	LpcCustomizer.prototype.setupPair = function (pair) {
		var self = this;
		var sync = function () {
			self.syncCanvasSize(pair);
		};

		if (pair.img.complete && pair.img.naturalWidth > 0) {
			sync();
		} else {
			pair.img.addEventListener('load', sync, { once: true });
		}

		if (window.ResizeObserver) {
			pair.observer = new ResizeObserver(sync);
			pair.observer.observe(pair.img);
		}
	};

	// Zone remplie : texte saisi, ou fichier choisi pour une zone image.
	LpcCustomizer.prototype.isZoneFilled = function (zoneId) {
		var input = this.root.querySelector('[data-lpc-zone="' + zoneId + '"]');
		if (!input) {
			return false;
		}
		if (input.type === 'file') {
			return !!(input.files && input.files.length) || !!this.imageCache[zoneId];
		}
		return input.value.trim() !== '';
	};

	LpcCustomizer.prototype.getZoneValue = function (zoneId) {
		var input = this.root.querySelector('[data-lpc-zone="' + zoneId + '"]');
		return input ? input.value : '';
	};

	LpcCustomizer.prototype.drawView = function (ctx, w, h, viewName) {
		ctx.clearRect(0, 0, w, h);
		var self = this;

		Object.keys(this.zones).forEach(function (zoneId) {
			var zone = self.zones[zoneId];
			if (zone.view !== viewName) {
				return;
			}

			if (zone.type === 'image') {
				self.drawImageZone(ctx, w, h, zoneId, zone);
				return;
			}

			if (zone.type !== 'text') {
				return;
			}
			var value = self.getZoneValue(zoneId).trim().toUpperCase();
			if (!value) {
				return;
			}
			var pos = zone.position || {};
			var style = zone.style || {};
			var x = w * (typeof pos.x === 'number' ? pos.x : 0.5);
			var y;
			// y_without_name : position alternative quand la zone "name" est vide (rétrocompat maillot)
			if (typeof pos.y_without_name === 'number') {
				y = self.getZoneValue('name').trim()
					? h * (typeof pos.y === 'number' ? pos.y : 0.5)
					: h * pos.y_without_name;
			} else {
				y = h * (typeof pos.y === 'number' ? pos.y : 0.5);
			}
			// when_empty : autre emplacement quand toutes les zones listées sont vides (retour client du
			// 19/12/2026 : sans logo club, le numéro du short descend au niveau du LEON'S, à la place du logo).
			var whenEmpty = pos.when_empty;
			if (whenEmpty && Array.isArray(whenEmpty.zones) && !whenEmpty.zones.some(self.isZoneFilled, self)) {
				if (typeof whenEmpty.x === 'number') {
					x = w * whenEmpty.x;
				}
				if (typeof whenEmpty.y === 'number') {
					y = h * whenEmpty.y;
				}
			}
			var face = self.getZoneFace(zone);
			var font = self.getFaceFont(face);
			var color = self.getFaceColor(face);
			var maxSize = isNumberZone(zoneId)
				? self.getNumberFontSize(ctx, w, h, font, zone)
				: self.getMaxFontSize(ctx, w, h, font);
			if (isInitialsZone(zoneId)) {
				maxSize = self.getInitialsFontSize(ctx, w, h, font, zone, maxSize);
			}

			// Zone avec un cadre (width/height) : le texte est ajusté pour tenir dedans, quelle que soit la police
			if (typeof pos.width === 'number' && typeof pos.height === 'number') {
				// `extra_positions` : même texte répété dans d'autres cadres (ex. initiales sur les deux gants)
				[pos].concat(Array.isArray(zone.extra_positions) ? zone.extra_positions : []).forEach(function (p, i) {
					self.drawTextInBox(ctx, value, i ? w * p.x : x, i ? h * p.y : y, w * p.width, h * p.height, self.getRotation(p), {
						font: font,
						color: color,
						maxSize: maxSize,
					});
				});
				return;
			}

			var baseSize = Math.round(w * (style.base_size_ratio || 0.05));
			if (maxSize) {
				baseSize = Math.min(baseSize, maxSize);
			}
			var maxWidth = w * (style.max_width_ratio || 0.85);
			var fontSize = self.fitFontSize(ctx, value, maxWidth, baseSize, font);
			self.drawText(ctx, value, x, y, fontSize, {
				font: font,
				color: color,
			});
		});
	};

	LpcCustomizer.prototype.drawImageZone = function (ctx, w, h, zoneId, zone) {
		var img = this.imageCache[zoneId];
		if (!img) {
			return;
		}
		var pos = zone.position || {};
		var boxW = w * (typeof pos.width === 'number' ? pos.width : 0.2);
		var boxH = h * (typeof pos.height === 'number' ? pos.height : 0.2);
		var cx = w * (typeof pos.x === 'number' ? pos.x : 0.5);
		var cy = h * (typeof pos.y === 'number' ? pos.y : 0.5);

		var scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
		var drawW = img.naturalWidth * scale;
		var drawH = img.naturalHeight * scale;

		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(this.getRotation(pos));
		ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
		ctx.restore();
	};

	// `position.rotation` : inclinaison du cadre en degrés (sens horaire), pour suivre un emplacement
	// dessiné en perspective sur la photo (ex. cuisse d'un pantalon)
	LpcCustomizer.prototype.getRotation = function (pos) {
		return typeof pos.rotation === 'number' ? (pos.rotation * Math.PI) / 180 : 0;
	};

	LpcCustomizer.prototype.onFileZoneChange = function (input) {
		var self = this;
		var zoneId = input.getAttribute('data-lpc-zone');
		var file = input.files && input.files[0];

		this.updateRemoveButtonVisibility(input);

		if (!file) {
			delete this.imageCache[zoneId];
			this.render();
			return;
		}

		var reader = new FileReader();
		reader.onload = function (event) {
			var img = new Image();
			img.onload = function () {
				self.imageCache[zoneId] = img;
				self.render();
			};
			img.src = event.target.result;
		};
		reader.readAsDataURL(file);
	};

	// Bouton « retirer », nom du fichier dans la zone d'envoi et état rempli, d'après le champ fichier.
	LpcCustomizer.prototype.updateRemoveButtonVisibility = function (input) {
		var zoneId = input.getAttribute('data-lpc-zone');
		var file = input.files && input.files[0];
		var button = this.root.querySelector('[data-lpc-zone-remove="' + zoneId + '"]');
		if (button) {
			button.hidden = !file;
		}
		var name = this.root.querySelector('[data-lpc-file-name="' + zoneId + '"]');
		if (name) {
			name.textContent = file ? file.name : name.getAttribute('data-empty');
		}
		var upload = input.closest('.lpc-customizer__upload');
		if (upload) {
			upload.classList.toggle('is-filled', !!file);
		}
	};

	LpcCustomizer.prototype.clearFileZone = function (zoneId) {
		var input = this.root.querySelector('input[type="file"][data-lpc-zone="' + zoneId + '"]');
		if (!input) {
			return;
		}
		input.value = '';
		this.onFileZoneChange(input);
		this.updateAddonsTotal();
	};

	LpcCustomizer.prototype.fitFontSize = function (ctx, text, maxWidth, baseFontSize, font) {
		var size = baseFontSize;
		ctx.font = "normal " + size + "px '" + font + "', sans-serif";
		while (size > 8 && ctx.measureText(text).width > maxWidth) {
			size -= 1;
			ctx.font = "normal " + size + "px '" + font + "', sans-serif";
		}
		return size;
	};

	/*
	 * Plus grande taille (px) à laquelle un texte tient dans un cadre boxW × boxH, avec une marge intérieure :
	 * la taille part de la hauteur du cadre (plafonnée à `maxSize`) et diminue jusqu'à ce que le texte
	 * réellement dessiné (mesure des glyphes, pas de l'em) tienne en largeur et en hauteur.
	 */
	LpcCustomizer.prototype.fitTextInBox = function (ctx, text, boxW, boxH, font, maxSize) {
		var maxW = boxW * 0.88;
		var maxH = boxH * 0.72;
		var size = Math.max(8, Math.round(boxH * 1.5));
		if (typeof maxSize === 'number' && maxSize > 0) {
			size = Math.min(size, Math.round(maxSize));
		}
		var metrics;

		ctx.textAlign = 'center';
		ctx.textBaseline = 'alphabetic';
		for (; size > 6; size -= 1) {
			ctx.font = "normal " + size + "px '" + font + "', sans-serif";
			metrics = ctx.measureText(text);
			if (
				metrics.width <= maxW &&
				metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent <= maxH
			) {
				break;
			}
		}
		if (!metrics) {
			ctx.font = "normal " + size + "px '" + font + "', sans-serif";
			metrics = ctx.measureText(text);
		}
		return { size: size, metrics: metrics };
	};

	/*
	 * Taille d'un numéro : celle d'un numéro de `max_length` chiffres (2 par défaut) dans son cadre, pour
	 * qu'un seul chiffre ait la même hauteur que deux (demande du 25/11/2026). Sans cadre : pas de plafond.
	 */
	LpcCustomizer.prototype.getNumberFontSize = function (ctx, w, h, font, zone) {
		var pos = zone.position || {};
		if (typeof pos.width !== 'number' || typeof pos.height !== 'number') {
			return null;
		}
		var digits = Math.max(1, Math.min(3, parseInt(zone.max_length, 10) || 2));
		var key = 'num|' + font + '|' + w + '|' + h + '|' + pos.width + '|' + pos.height + '|' + digits;
		if (!this.maxSizeCache[key]) {
			this.maxSizeCache[key] = this.fitTextInBox(ctx, new Array(digits + 1).join('8'), w * pos.width, h * pos.height, font).size;
		}
		return this.maxSizeCache[key];
	};

	/*
	 * Taille des initiales (demande client du 19/12/2026) : toujours celle de `max_length` lettres (4 par
	 * défaut), pour qu'une seule lettre ne soit pas plus grosse que quatre. Référence « PPPP » (largeur de lettre
	 * moyenne, exemple du client) ; des lettres plus larges (« MMMM », « WWWW ») rapetissent juste assez pour
	 * tenir dans le cadre.
	 */
	LpcCustomizer.prototype.getInitialsFontSize = function (ctx, w, h, font, zone, maxSize) {
		var pos = zone.position || {};
		var style = zone.style || {};
		var letters = Math.max(1, parseInt(zone.max_length, 10) || 4);
		var reference = new Array(letters + 1).join('P');
		var key = 'ini|' + font + '|' + w + '|' + h + '|' + JSON.stringify(pos) + '|' + letters + '|' + maxSize;
		if (!this.maxSizeCache[key]) {
			if (typeof pos.width === 'number' && typeof pos.height === 'number') {
				this.maxSizeCache[key] = this.fitTextInBox(ctx, reference, w * pos.width, h * pos.height, font, maxSize).size;
			} else {
				var baseSize = Math.round(w * (style.base_size_ratio || 0.05));
				if (maxSize) {
					baseSize = Math.min(baseSize, maxSize);
				}
				this.maxSizeCache[key] = this.fitFontSize(ctx, reference, w * (style.max_width_ratio || 0.85), baseSize, font);
			}
		}
		return this.maxSizeCache[key];
	};

	// Taille plafond pour une police et une taille de canvas (voir MAX_SIZE_REFERENCE).
	LpcCustomizer.prototype.getMaxFontSize = function (ctx, w, h, font) {
		var key = font + '|' + w + '|' + h;
		if (!this.maxSizeCache[key]) {
			this.maxSizeCache[key] = this.fitTextInBox(
				ctx,
				MAX_SIZE_REFERENCE.text,
				w * MAX_SIZE_REFERENCE.width,
				h * MAX_SIZE_REFERENCE.height,
				font
			).size;
		}
		return this.maxSizeCache[key];
	};

	/*
	 * Texte centré dans un cadre (cx, cy = centre ; boxW × boxH ; incliné de `rotation` radians). Centrage
	 * vertical sur les glyphes eux-mêmes : `textBaseline: middle` se cale sur l'em et décentre les
	 * capitales selon la police.
	 */
	LpcCustomizer.prototype.drawTextInBox = function (ctx, text, cx, cy, boxW, boxH, rotation, style) {
		var font = style.font || 'Slicker';
		var fit = this.fitTextInBox(ctx, text, boxW, boxH, font, style.maxSize);
		var size = fit.size;
		var metrics = fit.metrics;

		ctx.font = "normal " + size + "px '" + font + "', sans-serif";
		ctx.textAlign = 'center';
		ctx.textBaseline = 'alphabetic';
		var baselineY = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(rotation);
		ctx.fillStyle = style.color || '#FFFFFF';
		ctx.fillText(text, 0, baselineY);
		ctx.restore();
	};

	LpcCustomizer.prototype.drawText = function (ctx, text, x, y, fontSize, style) {
		var font = style.font || 'Slicker';
		ctx.font = "normal " + fontSize + "px '" + font + "', sans-serif";
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillStyle = style.color || '#FFFFFF';
		ctx.fillText(text, x, y);
	};

	LpcCustomizer.prototype.syncCanvasSize = function (pair) {
		var w = pair.img.clientWidth;
		var h = pair.img.clientHeight;
		if (!w || !h || !pair.img.naturalWidth) {
			return;
		}
		// Résolution du canvas = taille d'affichage réelle × densité de pixels de
		// l'écran (jusqu'à 2x), pas la taille native (souvent petite) de l'image
		// source : sinon le texte dessiné est étiré/flou une fois affiché en grand.
		var dpr = Math.min(window.devicePixelRatio || 1, 2);
		pair.logicalWidth = w;
		pair.logicalHeight = h;
		pair.canvas.width = Math.round(w * dpr);
		pair.canvas.height = Math.round(h * dpr);
		this.render();
	};

	LpcCustomizer.prototype.render = function () {
		var self = this;
		this.pairs.forEach(function (pair) {
			if (!pair.logicalWidth || !pair.logicalHeight) {
				return;
			}
			pair.draw(pair.canvas.getContext('2d'), pair.canvas.width, pair.canvas.height);
		});
	};

	LpcCustomizer.prototype.updateAddonsTotal = function () {
		if (!this.addonsTotalEl) {
			return;
		}
		var total = 0;
		var available = this.available;
		this.zoneInputs.forEach(function (input) {
			var value = available ? input.value.trim() : '';
			if (!value) {
				return;
			}
			var price = parseFloat(input.getAttribute('data-lpc-zone-price') || '0', 10);
			if (!isNaN(price)) {
				total += price;
			}
		});
		if (window.accounting && window.woocommerce_addons_params) {
			this.addonsTotalEl.innerHTML = accounting.formatMoney(total, {
				symbol: woocommerce_addons_params.currency_format_symbol,
				decimal: woocommerce_addons_params.currency_format_decimal_sep,
				thousand: woocommerce_addons_params.currency_format_thousand_sep,
				precision: woocommerce_addons_params.currency_format_num_decimals,
				format: woocommerce_addons_params.currency_format,
			});
		} else {
			this.addonsTotalEl.textContent = formatPrice(total);
		}
	};

	LpcCustomizer.prototype.updateImage = function (img, data) {
		if (!img) {
			return;
		}
		if (!data || !data.src || img.getAttribute('src') === data.src) {
			return;
		}
		var self = this;
		img.addEventListener(
			'load',
			function () {
				self.pairs.forEach(function (pair) {
					if (pair.img === img) {
						self.syncCanvasSize(pair);
					}
				});
			},
			{ once: true }
		);
		img.src = data.src;
		if (data.srcset) {
			img.srcset = data.srcset;
		} else {
			img.removeAttribute('srcset');
		}
		if (data.sizes) {
			img.sizes = data.sizes;
		} else {
			img.removeAttribute('sizes');
		}
	};

	// Couleur sélectionnée dans le formulaire de variations (vide tant qu'aucune n'est choisie).
	LpcCustomizer.prototype.getSelectedColor = function () {
		var select = document.querySelector(
			'.variations_form [name="' + this.viewImages.attribute + '"]'
		);
		return (select && select.value) || '';
	};

	// Images de personnalisation de la couleur ; une couleur sans images complètes
	// désactive le bloc (champs `disabled` = non envoyés avec le formulaire panier).
	LpcCustomizer.prototype.applyColor = function (color) {
		var images = this.viewImages.colors[color || this.viewImages.initialColor];
		this.setAvailable(!!images);
		if (!images) {
			return;
		}
		var self = this;
		this.pairs.forEach(function (pair) {
			self.updateImage(pair.img, images[pair.view]);
		});
	};

	LpcCustomizer.prototype.setAvailable = function (available) {
		if (this.available === available) {
			return;
		}
		this.available = available;
		if (this.body) {
			this.body.hidden = !available;
		}
		if (this.unavailableEl) {
			this.unavailableEl.hidden = available;
		}
		if (this.fieldset) {
			this.fieldset.disabled = !available;
		}
		this.updateAddonsTotal();
	};

	LpcCustomizer.prototype.bindVariations = function () {
		var self = this;
		var attribute = this.viewImages.attribute;
		this.onFoundVariation = function (event, variation) {
			var attrs = (variation && variation.attributes) || {};
			self.applyColor(attrs[attribute] || self.getSelectedColor());
		};
		// reset_data : sélection incomplète ou effacée — on suit la couleur encore choisie.
		this.onColorChange = function () {
			self.applyColor(self.getSelectedColor());
		};
		$(document.body).on('found_variation', '.variations_form', this.onFoundVariation);
		$(document.body).on('reset_data', '.variations_form', this.onColorChange);
		$(document.body).on('change', '.variations_form [name="' + attribute + '"]', this.onColorChange);
		this.applyColor(this.getSelectedColor());
	};

	LpcCustomizer.prototype.destroy = function () {
		this.pairs.forEach(function (pair) {
			if (pair.observer) {
				pair.observer.disconnect();
			}
		});
		$(document.body).off('found_variation', '.variations_form', this.onFoundVariation);
		$(document.body).off('reset_data', '.variations_form', this.onColorChange);
		$(document.body).off('change', '.variations_form [name="' + this.viewImages.attribute + '"]', this.onColorChange);
	};

	// Le bloc de personnalisation est rendu hors du <form> "Ajouter au panier"
	// (voir content-single-product.php du thème), en pleine largeur sous la
	// galerie/résumé. On relie ses champs au formulaire via l'attribut HTML
	// `form` : le navigateur les inclut alors dans la soumission (POST natif
	// ou FormData/serialize()) au même titre que s'ils étaient imbriqués
	// dedans, quelle que soit leur position réelle dans le DOM.
	function linkFieldsToCartForm(root) {
		var form = document.querySelector('.summary form.cart');
		if (!form) {
			return;
		}
		if (!form.id) {
			form.id = 'lpc-add-to-cart-form';
		}
		root.querySelectorAll('input, select, textarea').forEach(function (field) {
			field.setAttribute('form', form.id);
		});
	}

	$(function () {
		if (!window.lpcCustomizer || !window.lpcCustomizer.config) {
			return;
		}
		var root = document.querySelector('[data-lpc-customizer]');
		if (!root) {
			return;
		}
		linkFieldsToCartForm(root);
		var instance = new LpcCustomizer(root, window.lpcCustomizer.config);
		instance.init();
		root.lpcCustomizerInstance = instance;
	});
})(jQuery);
