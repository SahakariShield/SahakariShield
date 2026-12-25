from pathlib import Path
from jinja2 import Environment,FileSystemLoader,select_autoescape
from weasyprint import HTML
TEMPLATE_DIR=Path(__file__).parent/"templates"
def render_whitepaper_pdf(report:dict)->bytes:
    env=Environment(loader=FileSystemLoader(str(TEMPLATE_DIR)),autoescape=select_autoescape(["html","xml"]))
    return HTML(string=env.get_template("whitepaper.html").render(**report),base_url=str(TEMPLATE_DIR)).write_pdf()
