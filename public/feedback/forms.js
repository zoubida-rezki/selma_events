/* Shared behavior; scoped to each form. No submissions leave the browser. */
(() => {
  function init() {
    document.querySelectorAll(".salma-form").forEach(root => {
      if (root.dataset.sfReady) return;
      root.dataset.sfReady = "true";

      // Use labeled placeholders until actual local photographs are available.
      root.querySelectorAll(".sf-photo").forEach(photo => {
        const value = photo.style.getPropertyValue("--photo");
        const path = value.match(/url\(['"]?(.*?)['"]?\)/)?.[1];
        if (!path) return;
        const img = new Image();
        img.onload = () => {
          photo.classList.add("has-image");
          // A url() inside a custom property resolves against the stylesheet that
          // uses var() (forms.css lives in feedback/), not the page. Apply the
          // absolute URL the browser resolved for this page instead.
          photo.style.backgroundImage =
            'url("' + img.src + '"), linear-gradient(140deg, var(--form-border), var(--form-accent))';
        };
        img.src = path;
      });

      root.querySelectorAll("[data-demo-form]").forEach(form => {
        const status = form.querySelector(".sf-status");
        let showStep, activeStep = 0, steps = [];
        if (form.hasAttribute("data-multistep")) {
          steps = [...form.querySelectorAll(".sf-step")];
          const back = form.querySelector("[data-back]");
          const next = form.querySelector("[data-next]");
          const finish = form.querySelector("[data-finish]");
          showStep = index => {
            activeStep = index;
            steps.forEach((step,i) => {
              step.hidden = i !== index;
              // Disable hidden fields for native validation; preserve their values.
              step.querySelectorAll("input,select,textarea").forEach(f => f.disabled = i !== index);
            });
            root.querySelector("[data-step-number]").textContent = index + 1;
            root.querySelector(".sf-fill").style.width = ((index+1)/steps.length*100)+"%";
            back.disabled = index === 0;
            next.hidden = index === steps.length-1;
            finish.hidden = index !== steps.length-1;
            finish.disabled = index !== steps.length-1;
            status.textContent = "";
          };
          function nextStep() {
            if (form.reportValidity() && activeStep < steps.length-1) {
              showStep(activeStep+1);
              const heading = steps[activeStep].querySelector("h2");
              heading.tabIndex = -1; heading.focus();
            }
          }
          next.addEventListener("click", nextStep);
          back.addEventListener("click", () => showStep(Math.max(0,activeStep-1)));
          form.addEventListener("keydown", e => {
            if (e.key === "Enter" && e.target.tagName === "INPUT" && activeStep < steps.length-1) {
              e.preventDefault(); nextStep();
            }
          });
          showStep(0);
        } else {
          form.querySelectorAll('[type="submit"]').forEach(b => b.disabled = false);
        }

        form.addEventListener("submit", e => {
          e.preventDefault();
          if (steps.length && activeStep !== steps.length-1) return;
          if (!form.reportValidity()) return;
          // Earlier steps were validated before advancing. Include them in FormData.
          if (steps.length) steps.forEach(step => step.querySelectorAll("input,select,textarea").forEach(f => f.disabled = false));
          const data = new FormData(form);
          // Convert repeated checkbox fields to arrays for the eventual backend.
          const payload = {};
          for (const [key,value] of data.entries()) {
            if (Object.hasOwn(payload,key)) payload[key] = [].concat(payload[key],value);
            else payload[key] = value;
          }
          if (steps.length) showStep(activeStep);
          // PRODUCTION INTEGRATION POINT:
          // Replace demo status with a validated POST request to the agreed backend.
          // Do not log personal information or claim success until server confirms.
          status.textContent = "Thank you! This is a demonstration. No inquiry has been sent or appointment booked.";
        });

        const summary = form.querySelector("[data-selection-summary]");
        if (summary) {
          const update = () => {
            const selected = [...form.querySelectorAll('input[name="style"]:checked')].map(x=>x.value);
            summary.textContent = "Selected styles: " + (selected.length ? selected.join(", ") : "Still exploring");
          };
          form.addEventListener("change", update); update();
        }
        if (form.hasAttribute("data-contact-form")) {
          const input = form.querySelector("[data-contact-input]");
          const label = form.querySelector("[data-contact-label]");
          const update = () => {
            const method = form.querySelector('input[name="contact_method"]:checked').value;
            input.value = "";
            input.type = method === "email" ? "email" : "tel";
            input.autocomplete = input.type;
            input.placeholder = method === "email" ? "Your email address" : "Your phone number";
            label.textContent = method === "email" ? "Email address" : method === "whatsapp" ? "WhatsApp number" : "Phone number";
          };
          form.querySelectorAll('input[name="contact_method"]').forEach(r=>r.addEventListener("change",update));
          update();
        }
        form.querySelectorAll("[data-future-date]").forEach(input => {
          const parts = new Intl.DateTimeFormat("en-US",{timeZone:"America/Chicago",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
          const get = k => parts.find(x=>x.type===k).value;
          input.min = get("year")+"-"+get("month")+"-"+get("day");
        });
      });

      const menu = root.querySelector("[data-path-menu]");
      if (menu) {
        const panels = [...root.querySelectorAll("[data-path-panel]")];
        let trigger;
        menu.querySelectorAll("[data-open-path]").forEach(button=>button.addEventListener("click",()=>{
          trigger=button; menu.hidden=true;
          panels.forEach(p=>p.hidden=p.dataset.pathPanel!==button.dataset.openPath);
          panels.find(p=>!p.hidden)?.querySelector("[data-return-path]")?.focus();
        }));
        panels.forEach(panel=>panel.querySelector("[data-return-path]").addEventListener("click",()=>{
          panels.forEach(p=>p.hidden=true);menu.hidden=false;trigger?.focus();
        }));
      }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",init);
  else init();
})();
