import { RotateCcw, Route } from 'lucide-react';
import { TimelineNote } from './TimelineNote';

export function AutoResumeMessage({ language, index, manual }: { language: 'zh' | 'en'; index: number; manual?: boolean }) {
  const zh = language === 'zh';
  if (manual) return <TimelineNote className="auto-resume-message" index={index} icon={Route}
    label={zh ? '已请求换个思路继续' : 'Requested a different approach'}/>;
  return <TimelineNote className="auto-resume-message" index={index} icon={RotateCcw}
    label={zh ? '已发起自动续跑' : 'Automatic continuation requested'}>
    <span className="auto-resume-reason">{zh ? '上次响应中断' : 'Previous response interrupted'}</span>
  </TimelineNote>;
}
